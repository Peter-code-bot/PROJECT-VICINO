-- Pago al recibir, maquina de estados (T-02 de openspec/changes/2026-12-06-pago-al-recibir/tasks.md).
--
-- Internas, sin EXECUTE para nadie mas que el dueno (las llaman los RPC de
-- 20261206120200..20261206120400):
--   pagos_transicion_valida   los 17 pares validos del contrato.
--   pagos_cambiar_estado      toda transicion de una orden: estado esperado,
--                             fechas, bitacora, efecto en la venta y avisos.
--   pagos_hmac_codigo         HMAC-SHA256 del codigo de entrega (llave de Vault).
--   pagos_alertar             una alerta abierta por tipo, orden y cuenta.
--   pagos_aviso_chat          avisos pago_apartado y pago_cobrado (B6).
--   pagos_venta_con_orden_viva
-- y el disparador pagos_guardia_venta_protegida (B28): fuera del camino de
-- pagos nadie confirma, completa, cancela ni vence una venta 'protegido', ni
-- cambia modo_cobro salvo de 'directo' a 'protegido'. El camino de pagos se
-- distingue por la bandera de transaccion vicino.pagos_sistema, que solo
-- pagos_cambiar_estado enciende, justo antes de su UPDATE de la venta, y apaga
-- justo despues. confirmar_venta y guard_sale_confirmation_client_update no se
-- reescriben.
--
-- Orden de bloqueo: pagos_cambiar_estado supone tomados chat -> venta ->
-- candados del vendedor -> orden (Global Constraints de tasks.md). Vuelve a
-- tomar la orden con FOR UPDATE (reentrante) por si quien llama la olvido.
--
-- Sin BEGIN/COMMIT: scripts/apply-migration.mjs envuelve el archivo.
-- Reversion: docs/rollback/20261206120100_pagos_estados_rollback.sql

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Transiciones
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.pagos_transicion_valida(p_de text, p_a text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT coalesce((p_de, p_a) IN (
    ('pendiente_pago',    'autorizada'),
    ('pendiente_pago',    'expirada'),
    ('pendiente_pago',    'cancelada'),
    ('autorizada',        'captura_pendiente'),
    ('autorizada',        'cancelada'),
    ('autorizada',        'en_disputa'),
    ('captura_pendiente', 'cobrada'),
    ('captura_pendiente', 'captura_fallida'),
    ('captura_fallida',   'captura_pendiente'),
    ('captura_fallida',   'cancelada'),
    ('captura_fallida',   'en_disputa'),
    ('cobrada',           'en_disputa'),
    ('cobrada',           'reembolsada'),
    ('en_disputa',        'cobrada'),
    ('en_disputa',        'captura_pendiente'),
    ('en_disputa',        'cancelada'),
    ('en_disputa',        'reembolsada')), false)
$$;

-- ---------------------------------------------------------------------------
-- Alertas, avisos, HMAC y orden viva
-- ---------------------------------------------------------------------------

-- Una sola alerta abierta por (tipo, orden, cuenta): el ON CONFLICT repite las
-- expresiones del indice pagos_alertas_una_abierta (20261206120000).
CREATE FUNCTION public.pagos_alertar(p_tipo text, p_orden_id uuid DEFAULT NULL,
  p_cuenta_id uuid DEFAULT NULL, p_detalle jsonb DEFAULT '{}'::jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO public.pagos_alertas (tipo, orden_id, cuenta_id, detalle)
  VALUES (p_tipo, p_orden_id, p_cuenta_id, coalesce(p_detalle, '{}'::jsonb))
  ON CONFLICT (tipo,
               coalesce(orden_id, '00000000-0000-0000-0000-000000000000'::uuid),
               coalesce(cuenta_id, '00000000-0000-0000-0000-000000000000'::uuid))
    WHERE atendida_at IS NULL
  DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id IS NOT NULL;
END
$$;

-- Aviso centrado en el chat de la venta (B6): pago_apartado con autor el
-- comprador, pago_cobrado con autor el vendedor; uno por venta y tipo
-- (messages_unique_pago_aviso). Sin chat, sin venta o con el chat borrado no
-- hace nada. Corre como el dueno: los guardias de bloqueo y de ritmo de
-- messages solo miran anon, authenticated y service_role.
CREATE FUNCTION public.pagos_aviso_chat(p_orden_id uuid, p_tipo text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_orden public.ordenes_pago%ROWTYPE;
  v_autor uuid;
  v_texto text;
BEGIN
  IF p_tipo = 'pago_apartado' THEN
    v_texto := 'Pago al recibir: el banco apart' || chr(243) || ' el monto. Se cobra cuando el comprador da su c'
      || chr(243) || 'digo.';
  ELSIF p_tipo = 'pago_cobrado' THEN
    v_texto := 'Pago al recibir: cobrado.';
  ELSE
    RAISE EXCEPTION 'pagos: aviso desconocido' USING ERRCODE = 'PT422', HINT = 'evento_invalido';
  END IF;

  SELECT * INTO v_orden FROM public.ordenes_pago WHERE id = p_orden_id;
  IF NOT FOUND OR v_orden.chat_id IS NULL OR v_orden.sale_confirmation_id IS NULL THEN
    RETURN;
  END IF;
  v_autor := CASE p_tipo WHEN 'pago_apartado' THEN v_orden.buyer_id ELSE v_orden.seller_id END;
  IF v_autor IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.chats c
        WHERE c.id = v_orden.chat_id AND v_autor IN (c.comprador_id, c.vendedor_id)) THEN
    RETURN;
  END IF;

  INSERT INTO public.messages (chat_id, autor_id, texto, sale_confirmation_id, message_type)
  VALUES (v_orden.chat_id, v_autor, v_texto, v_orden.sale_confirmation_id, p_tipo)
  ON CONFLICT (sale_confirmation_id, message_type)
    WHERE message_type IN ('pago_apartado', 'pago_cobrado') AND sale_confirmation_id IS NOT NULL
  DO NOTHING;
END
$$;

-- HMAC del codigo de entrega. Lee la llave de Vault si no se la pasan (el
-- filtro del chat la lee una vez y la pasa en cada ventana).
CREATE FUNCTION public.pagos_hmac_codigo(p_orden_id uuid, p_codigo text, p_llave text DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_llave text := p_llave;
BEGIN
  IF v_llave IS NULL THEN
    SELECT s.decrypted_secret INTO v_llave
      FROM vault.decrypted_secrets s WHERE s.name = 'pagos_codigo_llave';
  END IF;
  IF v_llave IS NULL OR v_llave = '' THEN
    RAISE EXCEPTION 'pagos: falta la llave del codigo' USING ERRCODE = '55000', HINT = 'error_interno';
  END IF;
  RETURN encode(extensions.hmac(p_orden_id::text || ':' || p_codigo, v_llave, 'sha256'), 'hex');
END
$$;

CREATE FUNCTION public.pagos_venta_con_orden_viva(p_sale_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.ordenes_pago o
     WHERE o.sale_confirmation_id = p_sale_id
       AND o.estado IN ('pendiente_pago', 'autorizada', 'captura_pendiente', 'captura_fallida', 'en_disputa'))
$$;

-- ---------------------------------------------------------------------------
-- Cambiar de estado
-- ---------------------------------------------------------------------------
-- Exige estado = p_de y una transicion valida (PT409 estado_no_permite);
-- en_disputa -> cobrada, ademas, algo capturado. Fechas: cerrada_at al entrar
-- a cobrada, cancelada, expirada o reembolsada y NULL al entrar a en_disputa;
-- cobrada_at y reclamo_hasta solo la primera vez. Una fila en la bitacora.
-- La venta cambia solo si sigue pending_confirmation (B2, B17). Los avisos:
-- pago_apartado al entrar a autorizada, pago_cobrado al entrar a cobrada.
CREATE FUNCTION public.pagos_cambiar_estado(p_orden_id uuid, p_de text, p_a text, p_evento text,
  p_actor uuid DEFAULT NULL, p_datos jsonb DEFAULT '{}'::jsonb)
RETURNS public.ordenes_pago
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_orden    public.ordenes_pago%ROWTYPE;
  v_primera  boolean;
  v_venta    public.sale_confirmations%ROWTYPE;
BEGIN
  SELECT * INTO v_orden FROM public.ordenes_pago WHERE id = p_orden_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pagos: orden no disponible' USING ERRCODE = 'PT404', HINT = 'orden_no_disponible';
  END IF;
  IF v_orden.estado IS DISTINCT FROM p_de OR NOT public.pagos_transicion_valida(p_de, p_a)
     OR (p_de = 'en_disputa' AND p_a = 'cobrada' AND v_orden.monto_capturado <= 0) THEN
    RAISE EXCEPTION 'pagos: transicion no permitida' USING ERRCODE = 'PT409', HINT = 'estado_no_permite';
  END IF;

  v_primera := p_a = 'cobrada' AND v_orden.cobrada_at IS NULL;

  UPDATE public.ordenes_pago o
     SET estado         = p_a,
         cerrada_at     = CASE WHEN p_a IN ('cobrada', 'cancelada', 'expirada', 'reembolsada') THEN now()
                               WHEN p_a = 'en_disputa' THEN NULL
                               ELSE o.cerrada_at END,
         cobrada_at     = CASE WHEN v_primera THEN now() ELSE o.cobrada_at END,
         reclamo_hasta  = CASE WHEN v_primera AND o.reclamo_hasta IS NULL
                               THEN now() + CASE o.clase_plazo WHEN 'comida' THEN interval '2 hours'
                                                                ELSE interval '24 hours' END
                               ELSE o.reclamo_hasta END,
         actualizada_at = now()
   WHERE o.id = p_orden_id
  RETURNING * INTO v_orden;

  INSERT INTO public.ordenes_historial (orden_id, de, a, evento, actor_id, datos)
  VALUES (p_orden_id, p_de, p_a, p_evento, p_actor, coalesce(p_datos, '{}'::jsonb));

  IF v_primera THEN
    UPDATE public.pagos_cuentas_vendedor
       SET ventas_protegidas_ok = ventas_protegidas_ok + 1, actualizada_at = now()
     WHERE user_id = v_orden.seller_id;
  END IF;

  -- Efecto en la venta, solo si sigue pendiente. La bandera abre el paso a
  -- pagos_guardia_venta_protegida y se apaga en cuanto termina el UPDATE.
  IF v_orden.sale_confirmation_id IS NOT NULL AND p_a IN ('cobrada', 'cancelada', 'expirada') THEN
    SELECT * INTO v_venta FROM public.sale_confirmations
     WHERE id = v_orden.sale_confirmation_id FOR UPDATE;
    IF FOUND AND v_venta.status = 'pending_confirmation' THEN
      PERFORM set_config('vicino.pagos_sistema', 'on', true);
      IF p_a = 'cobrada' THEN
        UPDATE public.sale_confirmations
           SET buyer_confirmed = true, buyer_confirmed_at = now(), updated_at = now()
         WHERE id = v_venta.id;
      ELSIF p_a = 'cancelada' THEN
        UPDATE public.sale_confirmations
           SET status = 'cancelled', cancelled_at = now(), updated_at = now(),
               cancelled_by = CASE WHEN p_actor IN (v_venta.buyer_id, v_venta.seller_id) THEN p_actor END,
               cancel_reason = 'pago_al_recibir'
         WHERE id = v_venta.id;
      ELSE
        UPDATE public.sale_confirmations
           SET status = 'expired', updated_at = now()
         WHERE id = v_venta.id;
      END IF;
      PERFORM set_config('vicino.pagos_sistema', 'off', true);
    END IF;
  END IF;

  IF p_a = 'autorizada' THEN
    PERFORM public.pagos_aviso_chat(p_orden_id, 'pago_apartado');
  ELSIF p_a = 'cobrada' THEN
    PERFORM public.pagos_aviso_chat(p_orden_id, 'pago_cobrado');
  END IF;

  RETURN v_orden;
END
$$;

-- ---------------------------------------------------------------------------
-- Guardia de la venta protegida (B28)
-- ---------------------------------------------------------------------------
-- BEFORE UPDATE: revisa los valores nuevos de buyer_confirmed y status, asi no
-- depende del orden de los disparadores (complete_sale_on_mutual_confirm
-- corre antes por nombre y ya pudo poner 'completed').
CREATE FUNCTION public.pagos_guardia_venta_protegida()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF coalesce(current_setting('vicino.pagos_sistema', true), '') = 'on' THEN
    RETURN NEW;
  END IF;

  IF NEW.modo_cobro IS DISTINCT FROM OLD.modo_cobro
     AND NOT (OLD.modo_cobro = 'directo' AND NEW.modo_cobro = 'protegido') THEN
    RAISE EXCEPTION 'pagos: modo de cobro inmutable' USING ERRCODE = 'PT409', HINT = 'modo_cobro_inmutable';
  END IF;

  IF 'protegido' IN (OLD.modo_cobro, NEW.modo_cobro) THEN
    IF (coalesce(NEW.buyer_confirmed, false) AND NOT coalesce(OLD.buyer_confirmed, false))
       OR (NEW.status = 'completed' AND OLD.status IS DISTINCT FROM 'completed') THEN
      RAISE EXCEPTION 'pagos: la venta se confirma con el codigo de entrega'
        USING ERRCODE = 'PT409', HINT = 'usa_codigo_entrega';
    END IF;
    IF NEW.status IN ('cancelled', 'expired') AND OLD.status IS DISTINCT FROM NEW.status
       AND public.pagos_venta_con_orden_viva(OLD.id) THEN
      RAISE EXCEPTION 'pagos: la venta se cancela desde la orden'
        USING ERRCODE = 'PT409', HINT = 'usa_cancelar_orden';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER pagos_guardia_venta_protegida
  BEFORE UPDATE ON public.sale_confirmations
  FOR EACH ROW EXECUTE FUNCTION public.pagos_guardia_venta_protegida();

-- ---------------------------------------------------------------------------
-- Permisos: internas, solo el dueno.
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.pagos_transicion_valida(text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_alertar(text, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_aviso_chat(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_hmac_codigo(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_venta_con_orden_viva(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_cambiar_estado(uuid, text, text, text, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_guardia_venta_protegida() FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Verificacion
-- ---------------------------------------------------------------------------
DO $verify$
DECLARE
  f   text;
  rol text;
  n   integer;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.pagos_transicion_valida(text, text)',
    'public.pagos_alertar(text, uuid, uuid, jsonb)',
    'public.pagos_aviso_chat(uuid, text)',
    'public.pagos_hmac_codigo(uuid, text, text)',
    'public.pagos_venta_con_orden_viva(uuid)',
    'public.pagos_cambiar_estado(uuid, text, text, text, uuid, jsonb)',
    'public.pagos_guardia_venta_protegida()']
  LOOP
    FOREACH rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(rol, f, 'EXECUTE') THEN
        RAISE EXCEPTION 'pagos: % puede ejecutar %', rol, f;
      END IF;
    END LOOP;
    IF (SELECT p.proconfig IS NULL OR NOT ('search_path=""' = ANY (p.proconfig))
          FROM pg_catalog.pg_proc p WHERE p.oid = f::regprocedure) THEN
      RAISE EXCEPTION 'pagos: % sin search_path vacio', f;
    END IF;
  END LOOP;

  SELECT count(*) INTO n FROM (
    SELECT 1 FROM unnest(ARRAY['pendiente_pago', 'autorizada', 'captura_pendiente', 'captura_fallida',
                               'cobrada', 'en_disputa', 'cancelada', 'expirada', 'reembolsada']) de,
                  unnest(ARRAY['pendiente_pago', 'autorizada', 'captura_pendiente', 'captura_fallida',
                               'cobrada', 'en_disputa', 'cancelada', 'expirada', 'reembolsada']) a
     WHERE public.pagos_transicion_valida(de, a)) t;
  IF n <> 17 THEN
    RAISE EXCEPTION 'pagos: % transiciones validas, se esperaban 17', n;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger g
                  WHERE g.tgrelid = 'public.sale_confirmations'::regclass
                    AND g.tgname = 'pagos_guardia_venta_protegida' AND g.tgenabled IN ('O', 'A')) THEN
    RAISE EXCEPTION 'pagos: falta la guardia de la venta protegida';
  END IF;
END
$verify$;
