-- Pago al recibir, RPC de admin (T-05 de openspec/changes/2026-12-06-pago-al-recibir/tasks.md).
--
-- Solo service_role (Server Actions de /admin/pagos que piden la clave del
-- panel), con el actor explicito en p_actor_id. Patron de 20261118130000:
-- chequeo de canal, admin = fila en user_roles con role 'admin' (has_role
-- falla por el canal de servicio), nota de 10 a 1000 caracteres y una fila en
-- audit_log con action 'pagos.<nombre>'. Ningun efecto de dinero es directo:
-- capturar, anular y reembolsar son operaciones que ejecuta el trabajador.
--
--   pagos_habilitar_vendedor_piloto  habilita o no a un vendedor (crea la fila)
--   pagos_desvincular_cuenta         suelta la cuenta del proveedor
--   resolver_reclamo_orden           cierra un reclamo con su resultado
--   pagos_resolver_captura_fallida   reintenta o cancela una captura fallida
--   pagos_resolver_disputa           cierra una disputa sin reclamo
--   pagos_atender_alerta             marca una alerta como atendida
-- Interna nueva, sin EXECUTE salvo el dueno:
--   pagos_exigir_admin  canal, admin y nota, en ese orden.
--
-- audit_log.metadata lleva la decision, montos, ids de la orden y la nota del
-- admin; nunca nombres, correos, telefonos ni textos de las partes.
--
-- Sin BEGIN/COMMIT: scripts/apply-migration.mjs envuelve el archivo.
-- Reversion: docs/rollback/20261217090400_pagos_rpc_admin_rollback.sql

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Interna
-- ---------------------------------------------------------------------------

-- Canal de servidor, actor admin y nota valida; si no, el error del contrato.
CREATE FUNCTION public.pagos_exigir_admin(p_actor_id uuid, p_nota text)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  IF p_actor_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.user_roles ur WHERE ur.user_id = p_actor_id AND ur.role::text = 'admin') THEN
    RAISE EXCEPTION 'pagos: el actor no es admin' USING ERRCODE = '42501', HINT = 'no_es_admin';
  END IF;
  IF p_nota IS NULL OR char_length(btrim(p_nota)) NOT BETWEEN 10 AND 1000 THEN
    RAISE EXCEPTION 'pagos: nota requerida' USING ERRCODE = 'PT422', HINT = 'nota_requerida';
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- RPC de admin
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.pagos_habilitar_vendedor_piloto(p_actor_id uuid, p_user_id uuid, p_habilitar boolean,
  p_nota text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cuenta public.pagos_cuentas_vendedor%ROWTYPE;
BEGIN
  PERFORM public.pagos_exigir_admin(p_actor_id, p_nota);
  IF p_actor_id = p_user_id THEN
    RAISE EXCEPTION 'pagos: el admin es parte' USING ERRCODE = '42501', HINT = 'admin_es_parte';
  END IF;
  IF p_habilitar IS NULL THEN
    RAISE EXCEPTION 'pagos: accion invalida' USING ERRCODE = 'PT422', HINT = 'accion_invalida';
  END IF;
  IF p_user_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id) THEN
    RAISE EXCEPTION 'pagos: cuenta no disponible' USING ERRCODE = 'PT404', HINT = 'cuenta_no_disponible';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pagos:vendedor:' || p_user_id::text, 0));
  INSERT INTO public.pagos_cuentas_vendedor (user_id, habilitado_piloto)
  VALUES (p_user_id, p_habilitar)
  ON CONFLICT (user_id) DO UPDATE
    SET habilitado_piloto = EXCLUDED.habilitado_piloto, actualizada_at = now()
  RETURNING * INTO v_cuenta;

  INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (p_actor_id, 'pagos.pagos_habilitar_vendedor_piloto', 'pagos_cuenta', p_user_id::text,
          jsonb_build_object('habilitar', p_habilitar, 'nota', btrim(p_nota)));

  RETURN jsonb_build_object('habilitado_piloto', v_cuenta.habilitado_piloto, 'estado', v_cuenta.estado);
END
$$;

-- Suelta la cuenta del proveedor para que el vendedor vincule otra (C4). La
-- deja 'pendiente' aunque estuviera suspendida: es la salida de una suspension.
CREATE FUNCTION public.pagos_desvincular_cuenta(p_actor_id uuid, p_user_id uuid, p_nota text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cuenta public.pagos_cuentas_vendedor%ROWTYPE;
BEGIN
  PERFORM public.pagos_exigir_admin(p_actor_id, p_nota);
  IF p_user_id IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pagos:vendedor:' || p_user_id::text, 0));
  END IF;
  SELECT * INTO v_cuenta FROM public.pagos_cuentas_vendedor cv WHERE cv.user_id = p_user_id FOR UPDATE;
  IF NOT FOUND OR v_cuenta.cuenta_externa_id IS NULL THEN
    RAISE EXCEPTION 'pagos: cuenta no disponible' USING ERRCODE = 'PT404', HINT = 'cuenta_no_disponible';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ordenes_pago o
              WHERE o.seller_id = p_user_id
                AND o.estado IN ('pendiente_pago', 'autorizada', 'captura_pendiente', 'captura_fallida', 'en_disputa')) THEN
    RAISE EXCEPTION 'pagos: cuenta con ordenes vivas' USING ERRCODE = 'PT409', HINT = 'cuenta_con_ordenes_vivas';
  END IF;

  UPDATE public.pagos_cuentas_vendedor
     SET cuenta_externa_id = NULL, estado = 'pendiente', puede_cobrar = false,
         vinculaciones = vinculaciones + 1, actualizada_at = now()
   WHERE id = v_cuenta.id;

  INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (p_actor_id, 'pagos.pagos_desvincular_cuenta', 'pagos_cuenta', p_user_id::text,
          jsonb_build_object('estado_anterior', v_cuenta.estado, 'nota', btrim(p_nota)));
END
$$;

CREATE FUNCTION public.resolver_reclamo_orden(p_actor_id uuid, p_reclamo_id uuid, p_resultado text, p_nota text,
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
  IF v_orden.estado <> 'en_disputa' THEN
    RAISE EXCEPTION 'pagos: resultado no aplicable' USING ERRCODE = 'PT409', HINT = 'resultado_no_aplicable';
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
    IF v_orden.monto_capturado = 0 OR (p_resultado <> 'sin_efecto' AND v_pendiente <= 0) THEN
      RAISE EXCEPTION 'pagos: resultado no aplicable' USING ERRCODE = 'PT409', HINT = 'resultado_no_aplicable';
    END IF;
    IF p_resultado = 'reembolso_parcial'
       AND (p_monto_reembolso IS NULL OR p_monto_reembolso <= 0 OR p_monto_reembolso >= v_pendiente) THEN
      RAISE EXCEPTION 'pagos: monto invalido' USING ERRCODE = 'PT422', HINT = 'monto_invalido';
    END IF;
  END IF;

  v_monto := CASE p_resultado WHEN 'reembolso_total' THEN v_pendiente
                              WHEN 'reembolso_parcial' THEN p_monto_reembolso END;
  v_a := CASE p_resultado WHEN 'anular' THEN 'cancelada'
                          WHEN 'capturar' THEN 'captura_pendiente'
                          WHEN 'sin_efecto' THEN 'cobrada' END;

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

  IF p_resultado = 'anular' AND v_orden.pago_externo_id IS NOT NULL THEN
    v_op := public.pagos_crear_operacion(v_orden.id, 'anular', v_orden.monto_autorizado, p_actor_id, interval '0');
  ELSIF p_resultado = 'capturar' THEN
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

CREATE FUNCTION public.pagos_resolver_captura_fallida(p_actor_id uuid, p_orden_id uuid, p_accion text, p_nota text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_orden public.ordenes_pago%ROWTYPE;
  v_a     text;
  v_op    uuid;
BEGIN
  PERFORM public.pagos_exigir_admin(p_actor_id, p_nota);
  v_orden := public.pagos_bloquear_orden(p_orden_id);
  IF v_orden.id IS NULL THEN
    RAISE EXCEPTION 'pagos: orden no disponible' USING ERRCODE = 'PT404', HINT = 'orden_no_disponible';
  END IF;
  IF p_actor_id IN (v_orden.buyer_id, v_orden.seller_id) THEN
    RAISE EXCEPTION 'pagos: el admin es parte' USING ERRCODE = '42501', HINT = 'admin_es_parte';
  END IF;
  IF p_accion IS NULL OR p_accion NOT IN ('reintentar', 'cancelar') THEN
    RAISE EXCEPTION 'pagos: accion invalida' USING ERRCODE = 'PT422', HINT = 'accion_invalida';
  END IF;
  IF v_orden.estado <> 'captura_fallida' THEN
    RAISE EXCEPTION 'pagos: estado no permite' USING ERRCODE = 'PT409', HINT = 'estado_no_permite';
  END IF;

  IF p_accion = 'reintentar' THEN
    v_a := 'captura_pendiente';
    PERFORM public.pagos_cambiar_estado(v_orden.id, 'captura_fallida', v_a, 'captura.reintentada', p_actor_id);
    v_op := public.pagos_crear_operacion(v_orden.id, 'capturar', v_orden.monto_autorizado, p_actor_id, interval '0');
  ELSE
    v_a := 'cancelada';
    PERFORM public.pagos_cambiar_estado(v_orden.id, 'captura_fallida', v_a, 'orden.cancelada', p_actor_id,
      jsonb_build_object('motivo', 'captura_fallida', 'por', 'admin'));
    IF v_orden.pago_externo_id IS NOT NULL THEN
      v_op := public.pagos_crear_operacion(v_orden.id, 'anular', v_orden.monto_autorizado, p_actor_id, interval '0');
    END IF;
  END IF;

  UPDATE public.pagos_alertas
     SET atendida_at = now(), atendida_por = p_actor_id, nota = btrim(p_nota)
   WHERE tipo = 'captura_fallida' AND orden_id = v_orden.id AND atendida_at IS NULL;

  INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (p_actor_id, 'pagos.pagos_resolver_captura_fallida', 'orden_pago', v_orden.id::text,
          jsonb_build_object('accion', p_accion, 'operacion_id', v_op, 'nota', btrim(p_nota)));

  RETURN jsonb_build_object('estado', v_a, 'operacion_id', v_op);
END
$$;

-- Disputa sin reclamo (pago o reembolso fuera de banda): sin esta RPC la orden
-- se quedaba en en_disputa para siempre. Mismos resultados y reglas que
-- resolver_reclamo_orden. No aplica con un reclamo abierto (eso es
-- resolver_reclamo_orden), con un contracargo abierto (lo cierra el proveedor)
-- ni con una operacion pendiente (el trabajador aun no termina).
CREATE FUNCTION public.pagos_resolver_disputa(p_actor_id uuid, p_orden_id uuid, p_resultado text, p_nota text,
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
    IF v_orden.monto_capturado = 0 OR (p_resultado <> 'sin_efecto' AND v_pendiente <= 0) THEN
      RAISE EXCEPTION 'pagos: resultado no aplicable' USING ERRCODE = 'PT409', HINT = 'resultado_no_aplicable';
    END IF;
    IF p_resultado = 'reembolso_parcial'
       AND (p_monto_reembolso IS NULL OR p_monto_reembolso <= 0 OR p_monto_reembolso >= v_pendiente) THEN
      RAISE EXCEPTION 'pagos: monto invalido' USING ERRCODE = 'PT422', HINT = 'monto_invalido';
    END IF;
  END IF;

  v_monto := CASE p_resultado WHEN 'reembolso_total' THEN v_pendiente
                              WHEN 'reembolso_parcial' THEN p_monto_reembolso END;
  v_a := CASE p_resultado WHEN 'anular' THEN 'cancelada'
                          WHEN 'capturar' THEN 'captura_pendiente'
                          WHEN 'sin_efecto' THEN 'cobrada' END;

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
   WHERE tipo = 'fuera_de_banda' AND orden_id = v_orden.id AND atendida_at IS NULL;

  INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (p_actor_id, 'pagos.pagos_resolver_disputa', 'orden_pago', v_orden.id::text,
          jsonb_build_object('resultado', p_resultado, 'monto_reembolso', v_monto,
                             'operacion_id', v_op, 'nota', btrim(p_nota)));

  RETURN jsonb_build_object('estado', coalesce(v_a, v_orden.estado), 'operacion_id', v_op);
END
$$;

-- Una alerta ya atendida cuenta como no disponible: no se pisa la nota.
CREATE FUNCTION public.pagos_atender_alerta(p_actor_id uuid, p_alerta_id uuid, p_nota text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_alerta public.pagos_alertas%ROWTYPE;
BEGIN
  PERFORM public.pagos_exigir_admin(p_actor_id, p_nota);
  UPDATE public.pagos_alertas
     SET atendida_at = now(), atendida_por = p_actor_id, nota = btrim(p_nota)
   WHERE id = p_alerta_id AND atendida_at IS NULL
  RETURNING * INTO v_alerta;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pagos: alerta no disponible' USING ERRCODE = 'PT404', HINT = 'alerta_no_disponible';
  END IF;

  INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (p_actor_id, 'pagos.pagos_atender_alerta', 'pagos_alerta', p_alerta_id::text,
          jsonb_build_object('tipo', v_alerta.tipo, 'orden_id', v_alerta.orden_id, 'nota', btrim(p_nota)));
END
$$;

-- ---------------------------------------------------------------------------
-- Privilegios
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.pagos_exigir_admin(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.pagos_habilitar_vendedor_piloto(uuid, uuid, boolean, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pagos_desvincular_cuenta(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.resolver_reclamo_orden(uuid, uuid, text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pagos_resolver_captura_fallida(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pagos_resolver_disputa(uuid, uuid, text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pagos_atender_alerta(uuid, uuid, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.pagos_habilitar_vendedor_piloto(uuid, uuid, boolean, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.pagos_desvincular_cuenta(uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.resolver_reclamo_orden(uuid, uuid, text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.pagos_resolver_captura_fallida(uuid, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.pagos_resolver_disputa(uuid, uuid, text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.pagos_atender_alerta(uuid, uuid, text) TO service_role;

DO $verify$
DECLARE
  f   text;
  rol text;
BEGIN
  FOREACH rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_function_privilege(rol, 'public.pagos_exigir_admin(uuid, text)', 'EXECUTE') THEN
      RAISE EXCEPTION 'pagos: % puede ejecutar pagos_exigir_admin', rol;
    END IF;
  END LOOP;

  FOREACH f IN ARRAY ARRAY[
    'public.pagos_exigir_admin(uuid, text)',
    'public.pagos_habilitar_vendedor_piloto(uuid, uuid, boolean, text)',
    'public.pagos_desvincular_cuenta(uuid, uuid, text)',
    'public.resolver_reclamo_orden(uuid, uuid, text, text, integer)',
    'public.pagos_resolver_captura_fallida(uuid, uuid, text, text)',
    'public.pagos_resolver_disputa(uuid, uuid, text, text, integer)',
    'public.pagos_atender_alerta(uuid, uuid, text)']
  LOOP
    IF f <> 'public.pagos_exigir_admin(uuid, text)' THEN
      IF NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
        RAISE EXCEPTION 'pagos: service_role no puede ejecutar %', f;
      END IF;
      FOREACH rol IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        IF has_function_privilege(rol, f, 'EXECUTE') THEN
          RAISE EXCEPTION 'pagos: % puede ejecutar %', rol, f;
        END IF;
      END LOOP;
    END IF;
    IF (SELECT NOT p.prosecdef OR p.proconfig IS NULL OR NOT ('search_path=""' = ANY (p.proconfig))
          FROM pg_catalog.pg_proc p WHERE p.oid = f::regprocedure) THEN
      RAISE EXCEPTION 'pagos: % sin SECURITY DEFINER o sin search_path vacio', f;
    END IF;
  END LOOP;
END
$verify$;
