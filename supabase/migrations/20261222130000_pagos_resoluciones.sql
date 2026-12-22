-- Pago al recibir: las decisiones del admin no contradicen lo que ya paso ni lo que esta en curso.
--
--   resolver_reclamo_orden  como pagos_resolver_disputa: espera a que cierre el contracargo (contracargo_abierto)
--                           y a que termine la operacion pendiente (operacion_pendiente). Si la orden ya salio de
--                           la disputa por otro camino, el reclamo se cierra con el resultado que ya ocurrio, sin
--                           mover dinero: antes se quedaba abierto para siempre.
--   pagos_resolver_disputa  atiende tambien las alertas inconsistencia y reembolso_fallido de la orden.
--   Las dos                 si ya se devolvio todo, reembolso_total deja la orden en reembolsada sin pedir otro
--                           reembolso, y sin_efecto ya no aplica.
--
-- FRENO. Parte de los cuerpos de 20261217090400. Si los vivos son otros, se detiene sin aplicar nada: hay que
-- rehacer el cambio sobre la definicion viva.
--
-- Sin BEGIN/COMMIT: scripts/apply-migration.mjs envuelve el archivo.
-- Reversion: docs/rollback/20261222130000_pagos_resoluciones_rollback.sql

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     record;
  v_md5 text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.resolver_reclamo_orden(uuid, uuid, text, text, integer)', '034a31867944ef89565b564d47a34000'),
      ('public.pagos_resolver_disputa(uuid, uuid, text, text, integer)', '4000aaa7553362d73b2ed14e17a959ec')
    ) t(funcion, esperado)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
               WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS DISTINCT FROM v.esperado THEN
      RAISE EXCEPTION 'pagos: el cuerpo vivo de % no es el revisado (md5 %). No se aplica nada.', v.funcion, v_md5;
    END IF;
  END LOOP;
END
$freno$;

CREATE OR REPLACE FUNCTION public.resolver_reclamo_orden(p_actor_id uuid, p_reclamo_id uuid, p_resultado text, p_nota text,
  p_monto_reembolso integer DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_orden_id  uuid;
  v_orden     public.ordenes_pago%ROWTYPE;
  v_reclamo   public.ordenes_reclamos%ROWTYPE;
  v_pendiente integer;
  v_monto     integer;
  v_a         text;
  v_op        uuid;
  v_verif     boolean;
  v_viva      boolean;
BEGIN
  PERFORM public.pagos_exigir_admin(p_actor_id, p_nota);
  SELECT r.orden_id INTO v_orden_id FROM public.ordenes_reclamos r WHERE r.id = p_reclamo_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pagos: reclamo no disponible' USING ERRCODE = 'PT404', HINT = 'reclamo_no_disponible';
  END IF;
  -- Orden de candados: chat -> venta -> vendedor -> orden, y despues el reclamo.
  v_orden := public.pagos_bloquear_orden(v_orden_id);
  SELECT * INTO v_reclamo FROM public.ordenes_reclamos r WHERE r.id = p_reclamo_id FOR UPDATE;

  IF p_actor_id IN (v_orden.buyer_id, v_orden.seller_id) THEN
    RAISE EXCEPTION 'pagos: el admin es parte' USING ERRCODE = '42501', HINT = 'admin_es_parte';
  END IF;
  IF v_reclamo.estado <> 'abierto' THEN
    RAISE EXCEPTION 'pagos: reclamo cerrado' USING ERRCODE = 'PT409', HINT = 'reclamo_cerrado';
  END IF;
  IF p_resultado IS NULL
     OR p_resultado NOT IN ('anular', 'capturar', 'reembolso_total', 'reembolso_parcial', 'sin_efecto') THEN
    RAISE EXCEPTION 'pagos: accion invalida' USING ERRCODE = 'PT422', HINT = 'accion_invalida';
  END IF;
  v_viva := v_orden.estado = 'en_disputa';
  IF NOT v_viva THEN
    -- La orden ya salio de la disputa por otro camino (vencio la autorizacion, se devolvio todo): el reclamo
    -- solo se cierra con el resultado que ya ocurrio, sin mover dinero ni cambiar la orden.
    IF p_resultado IS DISTINCT FROM (CASE v_orden.estado WHEN 'cancelada' THEN 'anular'
                                                         WHEN 'reembolsada' THEN 'reembolso_total'
                                                         WHEN 'cobrada' THEN 'sin_efecto' END) THEN
      RAISE EXCEPTION 'pagos: resultado no aplicable' USING ERRCODE = 'PT409', HINT = 'resultado_no_aplicable';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM public.pagos_contracargos c WHERE c.orden_id = v_orden.id AND c.estado = 'abierto') THEN
    RAISE EXCEPTION 'pagos: hay un contracargo abierto' USING ERRCODE = 'PT409', HINT = 'contracargo_abierto';
  ELSIF EXISTS (SELECT 1 FROM public.pagos_operaciones op WHERE op.orden_id = v_orden.id AND op.estado = 'pendiente') THEN
    RAISE EXCEPTION 'pagos: operacion pendiente' USING ERRCODE = 'PT409', HINT = 'operacion_pendiente';
  END IF;

  v_pendiente := v_orden.monto_capturado - v_orden.monto_reembolsado;
  IF p_resultado IN ('anular', 'capturar') THEN
    IF v_orden.monto_capturado > 0 THEN
      RAISE EXCEPTION 'pagos: resultado no aplicable' USING ERRCODE = 'PT409', HINT = 'resultado_no_aplicable';
    END IF;
    IF p_resultado = 'capturar' THEN
      SELECT ce.verificado_at IS NOT NULL INTO v_verif
        FROM public.ordenes_codigo_entrega ce WHERE ce.orden_id = v_orden.id;
      IF NOT coalesce(v_verif, false) OR v_orden.pago_externo_id IS NULL THEN
        RAISE EXCEPTION 'pagos: resultado no aplicable' USING ERRCODE = 'PT409', HINT = 'resultado_no_aplicable';
      END IF;
    END IF;
  ELSE
    IF v_orden.monto_capturado = 0 OR (p_resultado <> 'reembolso_total' AND v_pendiente <= 0) THEN
      RAISE EXCEPTION 'pagos: resultado no aplicable' USING ERRCODE = 'PT409', HINT = 'resultado_no_aplicable';
    END IF;
    IF p_resultado = 'reembolso_parcial'
       AND (p_monto_reembolso IS NULL OR p_monto_reembolso <= 0 OR p_monto_reembolso >= v_pendiente) THEN
      RAISE EXCEPTION 'pagos: monto invalido' USING ERRCODE = 'PT422', HINT = 'monto_invalido';
    END IF;
  END IF;

  IF v_viva THEN
    v_monto := CASE p_resultado WHEN 'reembolso_total' THEN nullif(v_pendiente, 0)
                                WHEN 'reembolso_parcial' THEN p_monto_reembolso END;
    v_a := CASE p_resultado WHEN 'anular' THEN 'cancelada'
                            WHEN 'capturar' THEN 'captura_pendiente'
                            WHEN 'sin_efecto' THEN 'cobrada'
                            WHEN 'reembolso_total' THEN CASE WHEN v_monto IS NULL THEN 'reembolsada' END END;
  END IF;

  UPDATE public.ordenes_reclamos
     SET estado = 'resuelto', resultado = p_resultado, monto_reembolso = v_monto,
         resuelto_por = p_actor_id, nota_admin = btrim(p_nota), resuelto_at = now()
   WHERE id = p_reclamo_id;

  IF v_a IS NOT NULL THEN
    PERFORM public.pagos_cambiar_estado(v_orden.id, 'en_disputa', v_a, 'reclamo.resuelto', p_actor_id,
      jsonb_build_object('resultado', p_resultado));
  ELSE
    INSERT INTO public.ordenes_historial (orden_id, de, a, evento, actor_id, datos)
    VALUES (v_orden.id, NULL, NULL, 'reclamo.resuelto', p_actor_id,
            jsonb_build_object('resultado', p_resultado, 'monto', v_monto));
  END IF;

  IF v_a = 'cancelada' AND v_orden.pago_externo_id IS NOT NULL THEN
    v_op := public.pagos_crear_operacion(v_orden.id, 'anular', v_orden.monto_autorizado, p_actor_id, interval '0');
  ELSIF v_a = 'captura_pendiente' THEN
    v_op := public.pagos_crear_operacion(v_orden.id, 'capturar', v_orden.monto_autorizado, p_actor_id, interval '0');
  ELSIF v_monto IS NOT NULL THEN
    v_op := public.pagos_crear_operacion(v_orden.id, 'reembolsar', v_monto, p_actor_id, interval '0');
  END IF;

  UPDATE public.pagos_alertas
     SET atendida_at = now(), atendida_por = p_actor_id, nota = btrim(p_nota)
   WHERE tipo = 'reclamo_abierto' AND orden_id = v_orden.id AND atendida_at IS NULL;

  INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (p_actor_id, 'pagos.resolver_reclamo_orden', 'orden_reclamo', p_reclamo_id::text,
          jsonb_build_object('orden_id', v_orden.id, 'resultado', p_resultado, 'monto_reembolso', v_monto,
                             'operacion_id', v_op, 'nota', btrim(p_nota)));

  RETURN jsonb_build_object('estado', coalesce(v_a, v_orden.estado), 'operacion_id', v_op);
END
$$;

-- Disputa sin reclamo (pago o reembolso fuera de banda). Mismos resultados y reglas que resolver_reclamo_orden.
-- No aplica con un reclamo abierto (eso es resolver_reclamo_orden), con un contracargo abierto (lo cierra el
-- proveedor) ni con una operacion pendiente (el trabajador aun no termina).
CREATE OR REPLACE FUNCTION public.pagos_resolver_disputa(p_actor_id uuid, p_orden_id uuid, p_resultado text, p_nota text,
  p_monto_reembolso integer DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_orden     public.ordenes_pago%ROWTYPE;
  v_pendiente integer;
  v_monto     integer;
  v_a         text;
  v_op        uuid;
  v_verif     boolean;
BEGIN
  PERFORM public.pagos_exigir_admin(p_actor_id, p_nota);
  v_orden := public.pagos_bloquear_orden(p_orden_id);
  IF v_orden.id IS NULL THEN
    RAISE EXCEPTION 'pagos: orden no disponible' USING ERRCODE = 'PT404', HINT = 'orden_no_disponible';
  END IF;
  IF p_actor_id IN (v_orden.buyer_id, v_orden.seller_id) THEN
    RAISE EXCEPTION 'pagos: el admin es parte' USING ERRCODE = '42501', HINT = 'admin_es_parte';
  END IF;
  IF p_resultado IS NULL
     OR p_resultado NOT IN ('anular', 'capturar', 'reembolso_total', 'reembolso_parcial', 'sin_efecto') THEN
    RAISE EXCEPTION 'pagos: accion invalida' USING ERRCODE = 'PT422', HINT = 'accion_invalida';
  END IF;
  IF v_orden.estado <> 'en_disputa' THEN
    RAISE EXCEPTION 'pagos: estado no permite' USING ERRCODE = 'PT409', HINT = 'estado_no_permite';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ordenes_reclamos r WHERE r.orden_id = v_orden.id AND r.estado = 'abierto') THEN
    RAISE EXCEPTION 'pagos: hay un reclamo abierto' USING ERRCODE = 'PT409', HINT = 'reclamo_abierto';
  END IF;
  IF EXISTS (SELECT 1 FROM public.pagos_contracargos c WHERE c.orden_id = v_orden.id AND c.estado = 'abierto') THEN
    RAISE EXCEPTION 'pagos: hay un contracargo abierto' USING ERRCODE = 'PT409', HINT = 'contracargo_abierto';
  END IF;
  IF EXISTS (SELECT 1 FROM public.pagos_operaciones op WHERE op.orden_id = v_orden.id AND op.estado = 'pendiente') THEN
    RAISE EXCEPTION 'pagos: operacion pendiente' USING ERRCODE = 'PT409', HINT = 'operacion_pendiente';
  END IF;

  v_pendiente := v_orden.monto_capturado - v_orden.monto_reembolsado;
  IF p_resultado IN ('anular', 'capturar') THEN
    IF v_orden.monto_capturado > 0 THEN
      RAISE EXCEPTION 'pagos: resultado no aplicable' USING ERRCODE = 'PT409', HINT = 'resultado_no_aplicable';
    END IF;
    IF p_resultado = 'capturar' THEN
      SELECT ce.verificado_at IS NOT NULL INTO v_verif
        FROM public.ordenes_codigo_entrega ce WHERE ce.orden_id = v_orden.id;
      IF NOT coalesce(v_verif, false) OR v_orden.pago_externo_id IS NULL THEN
        RAISE EXCEPTION 'pagos: resultado no aplicable' USING ERRCODE = 'PT409', HINT = 'resultado_no_aplicable';
      END IF;
    END IF;
  ELSE
    IF v_orden.monto_capturado = 0 OR (p_resultado <> 'reembolso_total' AND v_pendiente <= 0) THEN
      RAISE EXCEPTION 'pagos: resultado no aplicable' USING ERRCODE = 'PT409', HINT = 'resultado_no_aplicable';
    END IF;
    IF p_resultado = 'reembolso_parcial'
       AND (p_monto_reembolso IS NULL OR p_monto_reembolso <= 0 OR p_monto_reembolso >= v_pendiente) THEN
      RAISE EXCEPTION 'pagos: monto invalido' USING ERRCODE = 'PT422', HINT = 'monto_invalido';
    END IF;
  END IF;

  v_monto := CASE p_resultado WHEN 'reembolso_total' THEN nullif(v_pendiente, 0)
                              WHEN 'reembolso_parcial' THEN p_monto_reembolso END;
  v_a := CASE p_resultado WHEN 'anular' THEN 'cancelada'
                          WHEN 'capturar' THEN 'captura_pendiente'
                          WHEN 'sin_efecto' THEN 'cobrada'
                          WHEN 'reembolso_total' THEN CASE WHEN v_monto IS NULL THEN 'reembolsada' END END;

  IF v_a IS NOT NULL THEN
    PERFORM public.pagos_cambiar_estado(v_orden.id, 'en_disputa', v_a, 'disputa.resuelta', p_actor_id,
      jsonb_build_object('resultado', p_resultado));
  ELSE
    INSERT INTO public.ordenes_historial (orden_id, de, a, evento, actor_id, datos)
    VALUES (v_orden.id, NULL, NULL, 'disputa.resuelta', p_actor_id,
            jsonb_build_object('resultado', p_resultado, 'monto', v_monto));
  END IF;

  IF p_resultado = 'anular' AND v_orden.pago_externo_id IS NOT NULL THEN
    v_op := public.pagos_crear_operacion(v_orden.id, 'anular', v_orden.monto_autorizado, p_actor_id, interval '0');
  ELSIF p_resultado = 'capturar' THEN
    v_op := public.pagos_crear_operacion(v_orden.id, 'capturar', v_orden.monto_autorizado, p_actor_id, interval '0');
  ELSIF v_monto IS NOT NULL THEN
    v_op := public.pagos_crear_operacion(v_orden.id, 'reembolsar', v_monto, p_actor_id, interval '0');
  END IF;

  UPDATE public.pagos_alertas
     SET atendida_at = now(), atendida_por = p_actor_id, nota = btrim(p_nota)
   WHERE tipo IN ('fuera_de_banda', 'inconsistencia', 'reembolso_fallido')
     AND orden_id = v_orden.id AND atendida_at IS NULL;

  INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (p_actor_id, 'pagos.pagos_resolver_disputa', 'orden_pago', v_orden.id::text,
          jsonb_build_object('resultado', p_resultado, 'monto_reembolso', v_monto,
                             'operacion_id', v_op, 'nota', btrim(p_nota)));

  RETURN jsonb_build_object('estado', coalesce(v_a, v_orden.estado), 'operacion_id', v_op);
END
$$;

-- CREATE OR REPLACE conserva los permisos.
DO $verify$
DECLARE
  f   text;
  rol text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.resolver_reclamo_orden(uuid, uuid, text, text, integer)',
                           'public.pagos_resolver_disputa(uuid, uuid, text, text, integer)']
  LOOP
    FOREACH rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(rol, f, 'EXECUTE') <> (rol = 'service_role') THEN
        RAISE EXCEPTION 'pagos: EXECUTE de % sobre % no es el esperado', rol, f;
      END IF;
    END LOOP;
    IF (SELECT NOT p.prosecdef OR p.proconfig IS NULL OR NOT ('search_path=""' = ANY (p.proconfig))
          FROM pg_catalog.pg_proc p WHERE p.oid = f::regprocedure) THEN
      RAISE EXCEPTION 'pagos: % sin SECURITY DEFINER o sin search_path vacio', f;
    END IF;
  END LOOP;
END
$verify$;
