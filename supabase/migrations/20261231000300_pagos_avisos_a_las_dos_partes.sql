-- Pago al recibir: las dos personas se enteran cuando un pago cambia, y una disputa del banco dice que lo es y hasta
-- cuándo se puede contestar.
--
--   pagos_aviso_chat
--       El aviso del chat le suena a quien no es su autor. A la otra persona, si no fue quien hizo el cambio, ahora le
--       llega uno en la campana, que también suena en su teléfono. Entre bloqueados, sin chat, o si el mensaje falla, no
--       hay mensaje: a cada una le llega el suyo en la campana.
--       La disputa del banco dice hasta qué día puede contestarla el vendedor, y que es en su panel de Stripe.
--   pagos_avisar_a (nueva, interna)
--       Una fila en notifications y su aviso al teléfono.
--   pagos_avisar_de_disputa (nueva, disparador)
--       La disputa que llega con el pago ya en revisión, o ya devuelto, no cambia el estado de la orden y por eso no
--       avisaba. Ahora sí: también tiene fecha límite.
--
-- Cuándo se avisa de lo demás, lo que dice cada aviso y quién escribe el del chat no cambian.
--
-- ORDEN CON LA WEB: mientras no haya compras, primero esta migración. Al revés también sirve: no se escribe ningún
-- aviso. Si ya las hay, primero la web: la de antes pinta estos avisos de la campana con el icono de un mensaje, y al
-- tocar el del teléfono abre las solicitudes y no el chat. La nueva, sin esta migración, no tiene ninguno que pintar.
--
-- FRENO. Parte del cuerpo de 20261227000900. Si el vivo es otro, no aplica nada. El que deja esta migración también
-- pasa: se puede repetir.
--
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261231000300_pagos_avisos_a_las_dos_partes_rollback.sql
-- Prueba: scripts/test-pagos-avisos-a-las-dos-partes-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     record;
  v_md5 text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.pagos_aviso_chat(uuid, text)', 'c103f85a05f6187df621f806afd27219', '5805317bf80125a4835122926c39140e'),
      ('public.pagos_avisar_a(uuid, text, text, text, jsonb, text)', NULL, '903962981cf8dc6263793ff3ede39c6a'),
      ('public.pagos_avisar_de_disputa()', NULL, '6f8a80fbe2683606725bf69233fae594')
    ) t(funcion, antes, ahora)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
               WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS DISTINCT FROM v.antes AND v_md5 IS DISTINCT FROM v.ahora THEN
      RAISE EXCEPTION 'pagos: el cuerpo vivo de % no es el revisado (md5 %). No se aplica nada.',
        v.funcion, coalesce(v_md5, 'no existe');
    END IF;
  END LOOP;
END
$freno$;

-- Un aviso para una persona: su fila en la campana y, si se puede, el teléfono. Si la fila falla, el error sube a quien
-- la llama; si falla el teléfono, la fila se queda.
--
-- p_abre dice qué abre: 'pago-chat:<chat>' o 'pago-alerta'. send-push solo hace sonar los tipos que ya conoce, así que
-- va con el de una oferta (su interruptor es «Ventas y citas», el de los pagos) y con p_abre en el id, que la app recibe
-- como recordId y traduce (rutaDeAvisoDePago, apps/web/lib/notificaciones/destino.ts). Ese id también agrupa los avisos
-- en el teléfono: lleva un pedazo del de la fila para que ninguno tape a otro, y cabe en los 64 bytes que admite iOS.
CREATE OR REPLACE FUNCTION public.pagos_avisar_a(p_user_id uuid, p_tipo text, p_titulo text, p_mensaje text,
  p_data jsonb, p_abre text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id  uuid;
  v_key text;
BEGIN
  INSERT INTO public.notifications (user_id, tipo, titulo, mensaje, data)
  VALUES (p_user_id, p_tipo, p_titulo, p_mensaje, p_data)
  RETURNING id INTO v_id;

  -- Mismo molde que las call_send_push_on_*: la llave sale de Vault en cada aviso.
  BEGIN
    SELECT decrypted_secret INTO v_key FROM vault.decrypted_secrets WHERE name = 'service_role_key';
    IF v_key IS NULL THEN
      RAISE WARNING 'service_role_key not in vault; skipping push for notifications id=%', v_id;
      RETURN;
    END IF;
    PERFORM net.http_post(
      url     := 'https://oxxdkwywprkfghhbnoto.supabase.co/functions/v1/send-push',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || v_key
      ),
      body    := jsonb_build_object(
        'type', 'INSERT', 'table', 'notifications', 'schema', 'public',
        'record', jsonb_build_object(
          'id', p_abre || ':' || left(replace(v_id::text, '-', ''), 12),
          'user_id', p_user_id, 'tipo', 'solicitud_oferta',
          'titulo', p_titulo, 'mensaje', p_mensaje, 'data', '{}'::jsonb
        ),
        'old_record', null
      ),
      timeout_milliseconds := 30000
    );
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'push dispatch failed for notifications id=%: % (sqlstate %)', v_id, SQLERRM, SQLSTATE;
  END;
END
$$;

-- Los avisos de un pago. Lo llaman pagos_cambiar_estado, responder_reclamo_orden y pagos_avisar_de_disputa dentro de la
-- transacción del pago: por eso su fallo no sale de aquí, y queda una alerta para un admin.
--
--   Aviso                      Autor       Ya lo sabe  Cuándo
--   pago_apartado              comprador   comprador   el banco aparta el monto; uno por venta
--   pago_cobrado               vendedor    vendedor*   se cobra; uno por venta
--   pago_cancelado_comprador   comprador   comprador   el comprador cancela
--   pago_cancelado_vendedor    vendedor    vendedor    el vendedor cancela
--   pago_vencido               comprador   nadie       se acaba el plazo de entrega: el vendedor ya no debe entregar
--   pago_cancelado             comprador   nadie       lo cierra otra cosa (la autorización vencida, un admin)
--   pago_reclamo               comprador   comprador   el comprador abre un reclamo
--   pago_reclamo_respondido    vendedor    vendedor    el vendedor responde ese reclamo
--   pago_contracargo_abierto   comprador   nadie       lo disputa con su banco
--   pago_contracargo           comprador   nadie       el banco resuelve esa disputa
--   pago_en_revision           vendedor    nadie       el pago se mueve por fuera de VICINO, desde su cuenta de cobro
--   pago_resuelto              vendedor    nadie       termina la revisión
--
-- El mensaje del chat le suena a quien no es su autor. El de la campana es para su autor, salvo que ya lo sepa; sin
-- mensaje, para las dos personas con esa misma salvedad. Así nadie recibe dos avisos de lo mismo.
-- * Lo sabe si acaba de teclear el código. Si el cobro salió después, ya no está mirando la pantalla.
CREATE OR REPLACE FUNCTION public.pagos_aviso_chat(p_orden_id uuid, p_tipo text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  -- En futuro: aquí la anulación apenas se encola, el banco no la ha hecho.
  c_libera CONSTANT text := ' No se cobra nada; el banco liberará el monto (puede tardar unos días).';
  c_dias   CONSTANT text[] := '{lunes,martes,miércoles,jueves,viernes,sábado,domingo}';
  c_meses  CONSTANT text[] :=
    '{enero,febrero,marzo,abril,mayo,junio,julio,agosto,septiembre,octubre,noviembre,diciembre}';
  v_orden      public.ordenes_pago%ROWTYPE;
  v_limite     timestamptz;
  v_en_mexico  timestamp;
  v_disputa    boolean;
  v_dice       text;
  v_autor      uuid;
  v_ya_lo_sabe uuid;
  v_en_el_chat boolean := false;
  v_fallo      text;
  v_para       uuid;
BEGIN
  SELECT * INTO v_orden FROM public.ordenes_pago WHERE id = p_orden_id;
  IF v_orden.id IS NULL THEN
    RETURN;
  END IF;

  -- La disputa se guarda antes que su aviso. Un pago también vuelve a revisión por un reclamo que seguía abierto: sin
  -- una disputa del banco no se habla de ella.
  SELECT c.fecha_limite, c.fecha_limite AT TIME ZONE 'America/Mexico_City' INTO v_limite, v_en_mexico
    FROM public.pagos_contracargos c
   WHERE c.orden_id = p_orden_id AND c.estado = 'abierto'
   ORDER BY c.creado_at DESC LIMIT 1;
  v_disputa := FOUND;

  v_dice := CASE
    WHEN p_tipo = 'pago_apartado' THEN 'el banco apartó el monto. Se cobra cuando el comprador da su código.'
    WHEN p_tipo = 'pago_cobrado' THEN 'cobrado.'
    WHEN p_tipo = 'pago_cancelado_comprador' THEN 'el comprador lo canceló.' || c_libera
    WHEN p_tipo = 'pago_cancelado_vendedor' THEN 'el vendedor lo canceló.' || c_libera
    WHEN p_tipo = 'pago_vencido' THEN 'se acabó el plazo de entrega.' || c_libera
    WHEN p_tipo = 'pago_cancelado' THEN 'el pago se canceló.' || c_libera
    WHEN p_tipo = 'pago_reclamo' THEN
      'el comprador reportó un problema. El vendedor puede responder al reclamo en este chat.'
    WHEN p_tipo = 'pago_reclamo_respondido' THEN
      'el vendedor respondió al reclamo. Su respuesta está en la tarjeta del pago.'
    WHEN p_tipo = 'pago_contracargo_abierto' AND v_disputa THEN 'el banco del comprador abrió una disputa. ' || CASE
      WHEN v_limite < now() THEN 'El plazo para contestarla ya terminó.'
      ELSE 'El vendedor puede contestarla en su panel de Stripe' || coalesce(' hasta el '
        || c_dias[extract(isodow FROM v_en_mexico)::integer] || ' ' || extract(day FROM v_en_mexico) || ' de '
        || c_meses[extract(month FROM v_en_mexico)::integer]
        || CASE WHEN extract(hour FROM v_en_mexico) IN (1, 13) THEN ' a la ' ELSE ' a las ' END
        || to_char(v_en_mexico, 'FMHH12:MI a.m.') || ', hora de Ciudad de México', '') || '.' END
    WHEN p_tipo IN ('pago_contracargo_abierto', 'pago_en_revision') THEN 'este pago está en revisión.'
    WHEN p_tipo IN ('pago_resuelto', 'pago_contracargo') THEN 'terminó la revisión.' || CASE
      WHEN v_orden.estado = 'reembolsada' THEN ' El dinero regresa al comprador.'
      WHEN v_orden.estado <> 'cobrada' THEN c_libera
      WHEN v_orden.monto_reembolsado > 0 THEN ' El pago queda cobrado y se reembolsaron $'
        || to_char(v_orden.monto_reembolsado / 100.0, 'FM999,990.00') || ' en total.'
      ELSE ' El pago queda cobrado.' END
    END;
  v_autor := CASE WHEN p_tipo IN ('pago_cobrado', 'pago_cancelado_vendedor', 'pago_reclamo_respondido',
                                  'pago_en_revision', 'pago_resuelto')
                  THEN v_orden.seller_id ELSE v_orden.buyer_id END;
  v_ya_lo_sabe := CASE
    WHEN p_tipo IN ('pago_apartado', 'pago_cancelado_comprador', 'pago_reclamo') THEN v_orden.buyer_id
    WHEN p_tipo IN ('pago_cancelado_vendedor', 'pago_reclamo_respondido') THEN v_orden.seller_id
    WHEN p_tipo = 'pago_cobrado' AND EXISTS (
      SELECT 1 FROM public.ordenes_codigo_entrega k
       WHERE k.orden_id = p_orden_id AND k.verificado_at > clock_timestamp() - interval '1 minute')
      THEN v_orden.seller_id
    END;

  BEGIN
    -- Un tipo que no conoce es un aviso que falla, no un pago que se detiene.
    IF v_dice IS NULL THEN
      RAISE EXCEPTION 'pagos: aviso desconocido' USING ERRCODE = 'PT422';
    END IF;
    -- Ya avisado: ni se intenta. Los BEFORE INSERT de messages suman el no leido antes de que ON CONFLICT descarte el
    -- mensaje.
    IF p_tipo IN ('pago_apartado', 'pago_cobrado') AND (
         EXISTS (SELECT 1 FROM public.messages m
                  WHERE m.sale_confirmation_id = v_orden.sale_confirmation_id AND m.message_type = p_tipo)
         OR EXISTS (SELECT 1 FROM public.notifications n
                     WHERE n.user_id IN (v_orden.buyer_id, v_orden.seller_id) AND n.tipo = 'aviso_de_pago'
                       AND n.data ->> 'orden_id' = p_orden_id::text AND n.data ->> 'aviso' = p_tipo)) THEN
      RETURN;
    END IF;
    -- El guardia de bloqueo de messages no mira a esta función (corre como su dueño): aquí va la misma regla.
    IF v_orden.sale_confirmation_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.chats c
                    WHERE c.id = v_orden.chat_id AND v_autor IN (c.comprador_id, c.vendedor_id))
       AND NOT EXISTS (SELECT 1 FROM public.user_blocks b
                        WHERE (b.blocker_id = v_orden.buyer_id AND b.blocked_id = v_orden.seller_id)
                           OR (b.blocker_id = v_orden.seller_id AND b.blocked_id = v_orden.buyer_id)) THEN
      -- Con su propia hora: una petición puede dejar dos avisos, y now() les daría la misma.
      INSERT INTO public.messages (chat_id, autor_id, texto, sale_confirmation_id, message_type, created_at)
      VALUES (v_orden.chat_id, v_autor, 'Pago al recibir: ' || v_dice, v_orden.sale_confirmation_id, p_tipo,
              clock_timestamp())
      ON CONFLICT (sale_confirmation_id, message_type)
        WHERE message_type IN ('pago_apartado', 'pago_cobrado') AND sale_confirmation_id IS NOT NULL
      DO NOTHING;
      IF NOT FOUND THEN
        RETURN;
      END IF;
      v_en_el_chat := true;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fallo := SQLSTATE;
    RAISE WARNING 'pagos_aviso_chat: la orden % se quedo sin el aviso % (%)', p_orden_id, p_tipo, v_fallo;
  END;

  -- Lo mismo que dice el chat, con el monto en el título para saber de qué pago habla. Nada de la otra persona.
  FOR v_para IN
    SELECT DISTINCT p.id FROM unnest(ARRAY[v_orden.buyer_id, v_orden.seller_id]) AS p(id)
     WHERE v_dice IS NOT NULL AND p.id IS NOT NULL AND p.id IS DISTINCT FROM v_ya_lo_sabe
       AND (NOT v_en_el_chat OR p.id = v_autor)
  LOOP
    BEGIN
      PERFORM public.pagos_avisar_a(v_para, 'aviso_de_pago',
        'Pago al recibir de $' || to_char(v_orden.monto_autorizado / 100.0, 'FM999,990.00'),
        upper(left(v_dice, 1)) || replace(substr(v_dice, 2), 'este chat', 'el chat'),
        jsonb_build_object('chat_id', v_orden.chat_id, 'orden_id', p_orden_id, 'aviso', p_tipo),
        'pago-chat:' || coalesce(v_orden.chat_id::text, ''));
    EXCEPTION WHEN OTHERS THEN
      v_fallo := coalesce(v_fallo, SQLSTATE);
      RAISE WARNING 'pagos_aviso_chat: el aviso % de la orden % no llego a la campana (%)', p_tipo, p_orden_id, SQLSTATE;
    END;
  END LOOP;

  IF v_fallo IS NOT NULL THEN
    BEGIN
      PERFORM public.pagos_alertar('aviso_fallido', p_orden_id, NULL,
        jsonb_build_object('aviso', p_tipo, 'sqlstate', v_fallo));
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'pagos_aviso_chat: la orden % tampoco tiene su alerta (%)', p_orden_id, SQLSTATE;
    END;
  END IF;
END
$$;

-- Con la orden cobrada avisa pagos_cambiar_estado, al pasarla a revisión. Antes de cobrarse, el aviso sale con el cobro.
CREATE OR REPLACE FUNCTION public.pagos_avisar_de_disputa()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.ordenes_pago o
              WHERE o.id = NEW.orden_id AND o.estado IN ('en_disputa', 'reembolsada')) THEN
    PERFORM public.pagos_aviso_chat(NEW.orden_id, 'pago_contracargo_abierto');
  END IF;
  RETURN NULL;
END
$$;

CREATE OR REPLACE TRIGGER pagos_avisar_de_disputa
  AFTER INSERT ON public.pagos_contracargos
  FOR EACH ROW WHEN (NEW.estado = 'abierto')
  EXECUTE FUNCTION public.pagos_avisar_de_disputa();

-- Internas: nadie las llama desde fuera de la base.
REVOKE ALL ON FUNCTION public.pagos_aviso_chat(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_avisar_a(uuid, text, text, text, jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_avisar_de_disputa() FROM PUBLIC, anon, authenticated, service_role;

DO $verify$
DECLARE
  v   record;
  rol text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.pagos_aviso_chat(uuid, text)', '5805317bf80125a4835122926c39140e'),
      ('public.pagos_avisar_a(uuid, text, text, text, jsonb, text)', '903962981cf8dc6263793ff3ede39c6a'),
      ('public.pagos_avisar_de_disputa()', '6f8a80fbe2683606725bf69233fae594')
    ) t(funcion, ahora)
  LOOP
    -- El md5 también dice que los acentos llegaron bien. Corren como su dueño: el de las tablas, a quien RLS no le
    -- esconde filas.
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = v.funcion::regprocedure AND p.prosecdef AND p.proconfig = ARRAY['search_path=""']
                      AND md5(replace(p.prosrc, chr(13), '')) = v.ahora
                      AND p.proowner = (SELECT c.relowner FROM pg_catalog.pg_class c
                                         WHERE c.oid = 'public.ordenes_pago'::regclass)) THEN
      RAISE EXCEPTION 'pagos: % no quedo como debe', v.funcion;
    END IF;
    FOREACH rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(rol, v.funcion, 'EXECUTE') THEN
        RAISE EXCEPTION 'pagos: % puede ejecutar %', rol, v.funcion;
      END IF;
    END LOOP;
  END LOOP;
END
$verify$;

NOTIFY pgrst, 'reload schema';
