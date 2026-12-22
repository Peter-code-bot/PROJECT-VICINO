-- Ensayo en STAGING: WhatsApp y varias cuentas en la misma bandeja de /chat.
-- STAGING ONLY: nunca contra produccion.
--
-- Con la bandeja unificada, un telefono tiene varias cuentas y cada una lee con
-- su propia sesion. Esto comprueba, en la base real, que las conversaciones de
-- WhatsApp de una cuenta no se ven ni se cuentan desde otra. Repite las
-- lecturas de la app con el rol y la identidad de cada cuenta:
--
--   - la lista: getWhatsAppChats (lib/chat-list-data.ts);
--   - el globo: noLeidosDeWhatsApp (chat/actions.ts) y contarNoLeidos;
--   - el hilo: chat/whatsapp/[id]/page.tsx, que da 404 si no hay fila;
--   - marcar leida y responder: sus dos RPC.
--
-- Cuentas sinteticas: A tiene el numero de WhatsApp, B es la otra cuenta del
-- mismo telefono, C les escribe a las dos por VICINO y D es admin.
--
-- Una sola transaccion que termina en ROLLBACK: no deja nada escrito. Corre
-- como postgres (SQL Editor del staging). Cada comprobacion revienta con un
-- mensaje claro si no da lo esperado. Si pasa todo, la ultima fila lo resume.
BEGIN;

DO $freno$
BEGIN
  IF (SELECT count(*) FROM public.profiles) > 20 THEN
    RAISE EXCEPTION 'FRENO: hay mas de 20 perfiles; esto no parece el staging';
  END IF;
  IF to_regclass('public.conversaciones_whatsapp') IS NULL THEN
    RAISE EXCEPTION 'PRECONDICION: falta la migracion 20261217100000_bandeja_whatsapp';
  END IF;
END
$freno$;

DO $ensayo$
DECLARE
  a constant uuid := '00e10000-0000-4000-8000-000000000001';
  b constant uuid := '00e10000-0000-4000-8000-000000000002';
  c constant uuid := '00e10000-0000-4000-8000-000000000003';
  d constant uuid := '00e10000-0000-4000-8000-000000000004';
  v_canal uuid;
  v_con_no_leidos uuid;
  v_leida uuid;
  v_chat_a uuid;
  v_chat_b uuid;
  v_cuenta record;
  v_ve record;
  v_wamid text;
  v_error text;
  v_ok text[] := '{}';
BEGIN
  -- Datos --------------------------------------------------------------------
  INSERT INTO auth.users (instance_id, id, aud, role, email, encrypted_password,
                          raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT '00000000-0000-0000-0000-000000000000', u.id, 'authenticated', 'authenticated',
         format('ensayo-wa-%s@ensayo.invalid', u.n), '',
         '{"provider":"email","providers":["email"]}'::jsonb,
         jsonb_build_object('full_name', format('Ensayo WhatsApp %s', u.n)), now(), now()
    FROM unnest(ARRAY[a, b, c, d]) WITH ORDINALITY AS u(id, n);
  INSERT INTO public.profiles (id, email)
  SELECT u.id, format('ensayo-wa-%s@ensayo.invalid', u.n)
    FROM unnest(ARRAY[a, b, c, d]) WITH ORDINALITY AS u(id, n)
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.user_roles (user_id, role) VALUES (d, 'admin') ON CONFLICT DO NOTHING;

  INSERT INTO public.canales_whatsapp (negocio_id, phone_number_id, waba_id, numero_mostrado)
  VALUES (a, '90000000000001', '90000000000002', '+52 222 000 0001')
  RETURNING id INTO v_canal;
  INSERT INTO public.conversaciones_whatsapp
    (canal_id, negocio_id, wa_id, nombre_perfil, ultimo_mensaje_texto, ultimo_mensaje_at, ultimo_entrante_at, no_leidos)
  VALUES (v_canal, a, '522220000011', 'Cliente uno', 'Hola', now(), now(), 3)
  RETURNING id INTO v_con_no_leidos;
  INSERT INTO public.conversaciones_whatsapp
    (canal_id, negocio_id, wa_id, nombre_perfil, ultimo_mensaje_texto, ultimo_mensaje_at, ultimo_entrante_at, no_leidos)
  VALUES (v_canal, a, '522220000012', 'Cliente dos', 'Gracias', now() - interval '1 hour', now() - interval '1 hour', 0)
  RETURNING id INTO v_leida;
  INSERT INTO public.mensajes_whatsapp (conversacion_id, negocio_id, direccion, wamid, tipo, texto, estado, marca_tiempo)
  SELECT v_con_no_leidos, a, 'entrante', 'wamid.ensayo-varias-cuentas-' || n, 'text', 'Mensaje ' || n, 'recibido',
         now() - make_interval(mins => 4 - n)
    FROM generate_series(1, 3) AS n;

  INSERT INTO public.chats (comprador_id, vendedor_id) VALUES (c, a) RETURNING id INTO v_chat_a;
  INSERT INTO public.chats (comprador_id, vendedor_id) VALUES (c, b) RETURNING id INTO v_chat_b;
  INSERT INTO public.messages (chat_id, autor_id, texto) VALUES
    (v_chat_a, c, 'Para A, uno'), (v_chat_a, c, 'Para A, dos'), (v_chat_b, c, 'Para B, uno');

  -- Lo que lee cada cuenta, con su rol y su identidad --------------------------
  FOR v_cuenta IN
    SELECT * FROM (VALUES
      ('A', a, 1, 2, 3, 3, 1, 2),
      ('B', b, 0, 0, 0, 0, 1, 1),
      ('C', c, 0, 0, 0, 0, 2, 0),
      ('D (admin)', d, 0, 0, 0, 0, 0, 0)
    ) AS esperado(nombre, id, canal, conversaciones, wa_no_leidos, wa_mensajes, chats, no_leidos)
  LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_cuenta.id, 'role', 'authenticated')::text, true);
    PERFORM set_config('role', 'authenticated', true);
    SELECT
      -- La lista pregunta primero si la cuenta tiene numero propio.
      (SELECT count(*) FROM public.canales_whatsapp WHERE negocio_id = v_cuenta.id) AS canal,
      -- Sin filtro a proposito: lo que separa las cuentas es la RLS.
      (SELECT count(*) FROM public.conversaciones_whatsapp) AS conversaciones,
      (SELECT coalesce(sum(no_leidos), 0) FROM public.conversaciones_whatsapp) AS wa_no_leidos,
      (SELECT count(*) FROM public.mensajes_whatsapp) AS wa_mensajes,
      (SELECT count(*) FROM public.chats
        WHERE id IN (v_chat_a, v_chat_b) AND v_cuenta.id IN (comprador_id, vendedor_id)) AS chats,
      (SELECT coalesce(sum(CASE WHEN comprador_id = v_cuenta.id THEN no_leidos_comprador ELSE no_leidos_vendedor END), 0)
         FROM public.chats
        WHERE id IN (v_chat_a, v_chat_b) AND v_cuenta.id IN (comprador_id, vendedor_id)) AS no_leidos,
      -- El hilo abierto por su direccion.
      (SELECT count(*) FROM public.conversaciones_whatsapp WHERE id = v_con_no_leidos) AS hilo
    INTO v_ve;
    PERFORM set_config('role', 'none', true);

    IF (v_ve.canal, v_ve.conversaciones, v_ve.wa_no_leidos, v_ve.wa_mensajes, v_ve.chats, v_ve.no_leidos)
       IS DISTINCT FROM
       (v_cuenta.canal::bigint, v_cuenta.conversaciones::bigint, v_cuenta.wa_no_leidos::bigint,
        v_cuenta.wa_mensajes::bigint, v_cuenta.chats::bigint, v_cuenta.no_leidos::bigint) THEN
      RAISE EXCEPTION '% ve % y se esperaba %', v_cuenta.nombre, v_ve, v_cuenta;
    END IF;
    IF v_ve.hilo <> (CASE WHEN v_cuenta.id = a THEN 1 ELSE 0 END) THEN
      RAISE EXCEPTION '% abre el hilo de A: % filas', v_cuenta.nombre, v_ve.hilo;
    END IF;
    v_ok := v_ok || format('%s: %s conversaciones de WhatsApp, globo %s (VICINO %s, WhatsApp %s)', v_cuenta.nombre,
                           v_ve.conversaciones, v_ve.no_leidos + v_ve.wa_no_leidos, v_ve.no_leidos, v_ve.wa_no_leidos);
  END LOOP;

  -- Ninguna otra cuenta escribe en la conversacion de A --------------------------
  FOR v_cuenta IN SELECT * FROM (VALUES ('B', b), ('C', c), ('D (admin)', d)) AS ajena(nombre, id) LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_cuenta.id, 'role', 'authenticated')::text, true);
    PERFORM set_config('role', 'authenticated', true);
    v_wamid := public.marcar_leida_conversacion_whatsapp(v_con_no_leidos);
    v_error := NULL;
    BEGIN
      PERFORM public.preparar_envio_whatsapp(v_con_no_leidos, 'No deberia salir');
    EXCEPTION WHEN OTHERS THEN
      v_error := SQLSTATE;
    END;
    PERFORM set_config('role', 'none', true);
    IF v_wamid IS NOT NULL THEN
      RAISE EXCEPTION '% recibio el mensaje de A al marcar leida', v_cuenta.nombre;
    END IF;
    IF v_error IS DISTINCT FROM 'P0002' THEN
      RAISE EXCEPTION '% pudo preparar una respuesta como A (%)', v_cuenta.nombre, coalesce(v_error, 'sin error');
    END IF;
  END LOOP;
  IF (SELECT no_leidos FROM public.conversaciones_whatsapp WHERE id = v_con_no_leidos) <> 3 THEN
    RAISE EXCEPTION 'otra cuenta cambio los no leidos de A';
  END IF;
  v_ok := v_ok || 'B, C y D no marcan leida ni responden la conversacion de A'::text;

  -- A lee su WhatsApp y el globo de B no se mueve ---------------------------------
  PERFORM set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  v_wamid := public.marcar_leida_conversacion_whatsapp(v_con_no_leidos);
  PERFORM set_config('role', 'none', true);
  IF v_wamid IS NULL OR (SELECT sum(no_leidos) FROM public.conversaciones_whatsapp WHERE negocio_id = a) <> 0 THEN
    RAISE EXCEPTION 'A no pudo marcar leida su propia conversacion';
  END IF;
  IF (SELECT no_leidos_vendedor FROM public.chats WHERE id = v_chat_b) <> 1 THEN
    RAISE EXCEPTION 'leer el WhatsApp de A movio los no leidos de B';
  END IF;
  v_ok := v_ok || 'A marca leida la suya y los no leidos de B siguen en 1'::text;

  -- Sin sesion ------------------------------------------------------------------
  PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
  PERFORM set_config('role', 'anon', true);
  v_error := NULL;
  BEGIN
    PERFORM count(*) FROM public.conversaciones_whatsapp;
  EXCEPTION WHEN OTHERS THEN
    v_error := SQLSTATE;
  END;
  PERFORM set_config('role', 'none', true);
  IF v_error IS DISTINCT FROM '42501' THEN
    RAISE EXCEPTION 'sin sesion se leen conversaciones (%)', coalesce(v_error, 'sin error');
  END IF;
  v_ok := v_ok || 'sin sesion no se lee nada'::text;

  PERFORM set_config('ensayo.resumen', array_to_string(v_ok, ' || '), true);
END
$ensayo$;

SELECT 'RESUMEN ' || current_setting('ensayo.resumen') AS resultado;

ROLLBACK;
