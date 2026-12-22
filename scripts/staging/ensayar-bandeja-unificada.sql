-- Ensayo en STAGING: varias cuentas del mismo telefono en una sola bandeja.
-- STAGING ONLY: nunca contra produccion.
--
-- Con NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA encendida, el telefono tiene una
-- cuenta abierta y otras dormidas, y lee y escribe con la sesion de cada una.
-- Esto repite en la base real, con el rol y la identidad de cada cuenta, lo que
-- hace la app:
--
--   - la lista: listaDeChats (lib/chat/lista-core.ts);
--   - el globo: contarNoLeidos (lib/chat/nucleos/no-leidos.ts);
--   - de quien es un chat: participaEnChat (lib/chat/sondear-cuenta.ts);
--   - abrirlo: cargarChat (lib/chat/cargar-chat.ts), con sus columnas;
--   - escribir, con texto y con foto; marcar leido; ocultar (lib/chat/nucleos).
--
-- No prueba la renovacion de sesiones de Supabase Auth: eso pide entrar de
-- verdad con dos cuentas en el mismo telefono.
--
-- Cuentas sinteticas: A es la abierta, B y D duermen en el mismo telefono (D es
-- admin) y C les escribe. A y B tambien platican entre si.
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
END
$freno$;

DO $ensayo$
DECLARE
  a constant uuid := '00e30000-0000-4000-8000-000000000001';
  b constant uuid := '00e30000-0000-4000-8000-000000000002';
  c constant uuid := '00e30000-0000-4000-8000-000000000003';
  d constant uuid := '00e30000-0000-4000-8000-000000000004';
  v_ca uuid;
  v_cb uuid;
  v_ab uuid;
  v_cuenta record;
  v_ve record;
  v_id uuid;
  v_n bigint;
  v_foto text;
  v_error text;
  v_ok text[] := '{}';
BEGIN
  -- Datos --------------------------------------------------------------------
  INSERT INTO auth.users (instance_id, id, aud, role, email, encrypted_password,
                          raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT '00000000-0000-0000-0000-000000000000', u.id, 'authenticated', 'authenticated',
         format('ensayo-bandeja-%s@example.invalid', u.n), '',
         '{"provider":"email","providers":["email"]}'::jsonb,
         jsonb_build_object('full_name', format('Ensayo Bandeja %s', u.n)), now(), now()
    FROM unnest(ARRAY[a, b, c, d]) WITH ORDINALITY AS u(id, n);
  INSERT INTO public.profiles (id, email)
  SELECT u.id, format('ensayo-bandeja-%s@example.invalid', u.n)
    FROM unnest(ARRAY[a, b, c, d]) WITH ORDINALITY AS u(id, n)
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.user_roles (user_id, role) VALUES (d, 'admin') ON CONFLICT DO NOTHING;

  INSERT INTO public.chats (comprador_id, vendedor_id) VALUES (c, a) RETURNING id INTO v_ca;
  INSERT INTO public.chats (comprador_id, vendedor_id) VALUES (c, b) RETURNING id INTO v_cb;
  INSERT INTO public.chats (comprador_id, vendedor_id) VALUES (a, b) RETURNING id INTO v_ab;
  INSERT INTO public.messages (chat_id, autor_id, texto, created_at) VALUES
    (v_ca, c, 'Para A, uno', now() - interval '9 minutes'), (v_ca, c, 'Para A, dos', now() - interval '8 minutes'),
    (v_cb, c, 'Para B, uno', now() - interval '7 minutes'), (v_ab, a, 'De A para B', now() - interval '6 minutes');

  -- 1. La lista, el globo y de quien es cada chat, como cada cuenta ---------------
  FOR v_cuenta IN
    SELECT * FROM (VALUES
      ('A (abierta)', a, ARRAY[v_ca, v_ab], 2, false),
      ('B (dormida)', b, ARRAY[v_cb, v_ab], 2, true),
      ('C (cliente)', c, ARRAY[v_ca, v_cb], 0, true),
      ('D (admin, dormida)', d, ARRAY[]::uuid[], 0, false)
    ) AS esperado(nombre, id, chats, globo, participa_en_cb)
  LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_cuenta.id, 'role', 'authenticated')::text, true);
    PERFORM set_config('role', 'authenticated', true);
    SELECT
      (SELECT coalesce(array_agg(lista.id), '{}')
         FROM (SELECT ch.id, ch.updated_at, ch.no_leidos_comprador, ch.no_leidos_vendedor, ch.oculto_para_comprador, ch.oculto_para_vendedor,
                      (SELECT ps.titulo FROM public.products_services ps WHERE ps.id = ch.ultimo_producto_id) AS producto
                 FROM public.chats ch WHERE v_cuenta.id IN (ch.comprador_id, ch.vendedor_id)) AS lista) AS chats,
      -- El otro lado de cada fila se lee con su nombre.
      (SELECT count(*) FROM public.chats ch
        WHERE v_cuenta.id IN (ch.comprador_id, ch.vendedor_id)
          AND 2 <> (SELECT count(*) FROM
                     (SELECT p.id, p.nombre, p.foto, p.es_vendedor, p.seller_type, p.nombre_negocio FROM public.profiles p
                       WHERE p.id IN (ch.comprador_id, ch.vendedor_id) AND p.nombre LIKE 'Ensayo Bandeja%') AS persona)) AS sin_nombre,
      (SELECT coalesce(sum(no_leidos_comprador), 0) FROM public.chats WHERE comprador_id = v_cuenta.id)
        + (SELECT coalesce(sum(no_leidos_vendedor), 0) FROM public.chats WHERE vendedor_id = v_cuenta.id) AS globo,
      EXISTS (SELECT 1 FROM public.chats WHERE id = v_cb) AS participa_en_cb,
      (SELECT count(*) FROM public.messages WHERE chat_id = v_cb) AS mensajes_de_cb
    INTO v_ve;
    PERFORM set_config('role', 'none', true);

    IF NOT (v_ve.chats @> v_cuenta.chats AND v_ve.chats <@ v_cuenta.chats) OR v_ve.globo <> v_cuenta.globo OR v_ve.sin_nombre <> 0 THEN
      RAISE EXCEPTION '1. % ve % y se esperaba %', v_cuenta.nombre, v_ve, v_cuenta;
    END IF;
    IF v_ve.participa_en_cb <> v_cuenta.participa_en_cb THEN
      RAISE EXCEPTION '1. % participa en el chat de C con B: %', v_cuenta.nombre, v_ve.participa_en_cb;
    END IF;
    -- El admin lee mensajes para moderar, no por la bandeja: cargarChat pide ser participante.
    IF v_cuenta.id = a AND v_ve.mensajes_de_cb <> 0 THEN
      RAISE EXCEPTION '1. A lee % mensajes del chat de B', v_ve.mensajes_de_cb;
    END IF;
  END LOOP;
  v_ok := v_ok || 'cada cuenta lista solo sus chats, con los dos nombres; globos A 2, B 2, C 0, D 0'::text;

  -- 2. Abrir el chat de B con la sesion de B: todas las columnas que pide la app ----
  PERFORM set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  PERFORM ch.id, ch.comprador_id, ch.vendedor_id, ch.ultimo_producto_id, ch.producto_revision, ch.deleted_at_comprador, ch.deleted_at_vendedor
     FROM public.chats ch WHERE ch.id = v_cb;
  PERFORM p.id, p.nombre, p.foto, p.trust_level, p.es_vendedor, p.seller_type, p.nombre_negocio FROM public.profiles p WHERE p.id IN (b, c);
  PERFORM id, titulo, precio, modo_precio, precio_negociable, imagen_principal, creador_id, estatus, is_hidden FROM public.products_services LIMIT 1;
  PERFORM s.id, s.product_id, s.buyer_id, s.seller_id, s.precio_acordado, s.cantidad, s.metodo_pago, s.tipo_entrega, s.status, s.initiated_by,
          s.buyer_confirmed, s.seller_confirmed, s.created_at, s.purchase_intent_message_id
     FROM public.sale_confirmations s WHERE s.chat_id = v_cb;
  SELECT count(*) INTO v_n FROM
    (SELECT id, chat_id, autor_id, texto, attachments, created_at, leido_por_comprador, leido_por_vendedor, message_type, intent_status,
            publicacion_id, sale_confirmation_id FROM public.messages WHERE chat_id = v_cb ORDER BY created_at DESC, id DESC LIMIT 50) AS hilo;
  IF v_n <> 1 THEN RAISE EXCEPTION '2. B abre su chat y ve % mensajes', v_n; END IF;

  -- 3. B contesta, con texto y con foto --------------------------------------------
  INSERT INTO public.messages (chat_id, autor_id, texto, attachments) VALUES (v_cb, b, 'Contesta B', '[]') RETURNING id INTO v_id;
  v_foto := format('%s/%s/%s.webp', v_cb, b, gen_random_uuid());
  INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('chat-media', v_foto, b, b::text, '{"mimetype":"image/webp"}');
  INSERT INTO public.messages (chat_id, autor_id, texto, attachments)
  VALUES (v_cb, b, '', jsonb_build_array(jsonb_build_object('path', v_foto, 'tipo', 'image', 'w', 10, 'h', 10)));
  PERFORM set_config('role', 'none', true);
  SELECT no_leidos_comprador AS de_c, no_leidos_vendedor AS de_b INTO v_ve FROM public.chats WHERE id = v_cb;
  IF v_id IS NULL OR (v_ve.de_c, v_ve.de_b) IS DISTINCT FROM (2, 1) THEN
    RAISE EXCEPTION '3. B contesto y los no leidos quedaron en %', v_ve;
  END IF;
  v_ok := v_ok || 'B abre su chat, contesta con texto y con foto, y a C le suben 2'::text;

  -- 4. Con la sesion de A no se toca el chat de B ------------------------------------
  PERFORM set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  FOR v_cuenta IN SELECT * FROM (VALUES
      ('escribir como B', format('INSERT INTO public.messages (chat_id, autor_id, texto) VALUES (%L, %L, ''Ajeno'')', v_cb, b), '42501'),
      ('escribir en su chat', format('INSERT INTO public.messages (chat_id, autor_id, texto) VALUES (%L, %L, ''Ajeno'')', v_cb, a), '42501'),
      ('subir una foto como B', format('INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES (''chat-media'', %L, %L)', format('%s/%s/x.webp', v_cb, b), a), '42501'),
      ('marcar leido como B', format('SELECT public.mark_messages_as_read(%L, %L)', v_cb, b), 'P0001')
    ) AS intento(que, sentencia, codigo)
  LOOP
    v_error := NULL;
    PERFORM set_config('role', 'authenticated', true);
    BEGIN
      EXECUTE v_cuenta.sentencia;
    EXCEPTION WHEN OTHERS THEN
      v_error := SQLSTATE;
    END;
    PERFORM set_config('role', 'none', true);
    IF v_error IS DISTINCT FROM v_cuenta.codigo THEN
      RAISE EXCEPTION '4. A pudo % (%)', v_cuenta.que, coalesce(v_error, 'sin error');
    END IF;
  END LOOP;
  PERFORM set_config('role', 'authenticated', true);
  UPDATE public.chats SET oculto_para_vendedor = true WHERE id = v_cb;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  SELECT v_n + count(*) INTO v_n FROM storage.objects WHERE bucket_id = 'chat-media' AND name = v_foto;
  PERFORM set_config('role', 'none', true);
  IF v_n <> 0 THEN RAISE EXCEPTION '4. A oculto el chat de B o vio su foto'; END IF;
  v_ok := v_ok || 'con la sesion de A no se escribe, ni se sube foto, ni se lee, ni se oculta el chat de B'::text;

  -- 5. Marcar leido es de cada cuenta, tambien en el chat entre A y B -----------------
  PERFORM set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  PERFORM public.mark_messages_as_read(v_ab, a);
  PERFORM set_config('role', 'none', true);
  IF (SELECT no_leidos_vendedor FROM public.chats WHERE id = v_ab) <> 1 THEN RAISE EXCEPTION '5. A leyo y le quito el pendiente a B'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  PERFORM public.mark_messages_as_read(v_cb, b);
  PERFORM set_config('role', 'none', true);
  SELECT (SELECT no_leidos_vendedor FROM public.chats WHERE id = v_cb) AS b_en_cb, (SELECT no_leidos_vendedor FROM public.chats WHERE id = v_ab) AS b_en_ab,
         (SELECT no_leidos_vendedor FROM public.chats WHERE id = v_ca) AS a_en_ca, (SELECT no_leidos_comprador FROM public.chats WHERE id = v_cb) AS c_en_cb
    INTO v_ve;
  IF (v_ve.b_en_cb, v_ve.b_en_ab, v_ve.a_en_ca, v_ve.c_en_cb) IS DISTINCT FROM (0, 1, 2, 2) THEN
    RAISE EXCEPTION '5. B leyo un chat y quedo %', v_ve;
  END IF;
  v_ok := v_ok || 'B marca leido un chat y nada mas cambia; en el chat entre A y B cada una lee lo suyo'::text;

  -- 6. Ocultar es de cada cuenta, y un mensaje nuevo lo trae de vuelta ------------------
  PERFORM set_config('role', 'authenticated', true);
  UPDATE public.chats SET oculto_para_vendedor = true, deleted_at_vendedor = clock_timestamp() WHERE id = v_cb;
  PERFORM set_config('role', 'none', true);
  SELECT oculto_para_vendedor AS b, oculto_para_comprador AS c INTO v_ve FROM public.chats WHERE id = v_cb;
  IF NOT v_ve.b OR coalesce(v_ve.c, false) THEN RAISE EXCEPTION '6. B oculto su chat y quedo %', v_ve; END IF;
  INSERT INTO public.messages (chat_id, autor_id, texto, created_at) VALUES (v_cb, c, 'Otra vez C', clock_timestamp() + interval '1 second');
  PERFORM set_config('role', 'authenticated', true);
  SELECT (SELECT oculto_para_vendedor FROM public.chats WHERE id = v_cb) AS oculto, (SELECT no_leidos_vendedor FROM public.chats WHERE id = v_cb) AS globo,
         (SELECT count(*) FROM public.messages m JOIN public.chats ch ON ch.id = m.chat_id WHERE ch.id = v_cb AND m.created_at > ch.deleted_at_vendedor) AS hilo
    INTO v_ve;
  PERFORM set_config('role', 'none', true);
  IF (v_ve.oculto, v_ve.globo, v_ve.hilo) IS DISTINCT FROM (false, 1, 1::bigint) THEN
    RAISE EXCEPTION '6. C volvio a escribir y B ve %', v_ve;
  END IF;
  v_ok := v_ok || 'B oculta el suyo, C no lo nota y su mensaje nuevo se lo devuelve a B desde cero'::text;

  -- 7. Un bloqueo o una suspension de B no tocan a A --------------------------------------
  INSERT INTO public.user_blocks (blocker_id, blocked_id) VALUES (c, b);
  FOR v_cuenta IN SELECT * FROM (VALUES ('bloqueada', 'PT404'), ('suspendida', '42501')) AS caso(que, codigo) LOOP
    IF v_cuenta.que = 'suspendida' THEN
      DELETE FROM public.user_blocks WHERE blocker_id = c AND blocked_id = b;
      UPDATE public.profiles SET is_hidden = true WHERE id = b;
    END IF;
    v_error := NULL;
    PERFORM set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
    PERFORM set_config('role', 'authenticated', true);
    BEGIN
      INSERT INTO public.messages (chat_id, autor_id, texto) VALUES (v_cb, b, 'No deberia salir');
    EXCEPTION WHEN OTHERS THEN
      v_error := SQLSTATE;
    END;
    PERFORM set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
    INSERT INTO public.messages (chat_id, autor_id, texto) VALUES (v_ca, a, 'A si puede');
    PERFORM set_config('role', 'none', true);
    IF v_error IS DISTINCT FROM v_cuenta.codigo THEN
      RAISE EXCEPTION '7. B % y al escribir dio %', v_cuenta.que, coalesce(v_error, 'sin error');
    END IF;
  END LOOP;
  v_ok := v_ok || 'B bloqueada o suspendida no escribe, y A sigue escribiendo'::text;

  -- 8. Sin sesion, y lo que hace falta para el tiempo real -----------------------------------
  PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
  PERFORM set_config('role', 'anon', true);
  v_n := 0;
  BEGIN
    SELECT count(*) INTO v_n FROM public.chats;
  EXCEPTION WHEN insufficient_privilege THEN
    v_n := 0;
  END;
  PERFORM set_config('role', 'none', true);
  IF v_n <> 0 THEN RAISE EXCEPTION '8. sin sesion se leen % chats', v_n; END IF;
  IF (SELECT count(*) FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename IN ('chats', 'messages')) <> 2 THEN
    RAISE EXCEPTION '8. chats o messages no estan en el tiempo real';
  END IF;
  v_ok := v_ok || 'sin sesion no se lee nada; chats y messages avisan en vivo'::text;

  PERFORM set_config('ensayo.resumen', array_to_string(v_ok, ' || '), true);
END
$ensayo$;

SELECT 'RESUMEN ' || current_setting('ensayo.resumen') AS resultado;

ROLLBACK;
