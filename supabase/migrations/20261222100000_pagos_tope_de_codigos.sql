-- Pago al recibir: tope de fallos de codigo por comprador y salida de una cuenta suspendida.
--
--   validar_codigo_entrega    los 20 fallos en 30 dias que suspenden al vendedor cuentan hasta 5 por
--                             comprador (hacen falta al menos 4) y desde la ultima reactivacion. Un
--                             codigo congelado responde codigo_congelado aunque ademas este bloqueado.
--   pagos_reactivar_cuenta    nueva, de admin: la unica salida de una cuenta suspendida.
--   pagos_desvincular_cuenta  ya no levanta una suspension, y un admin no la usa con su cuenta.
--   pagos_atender_alerta      un admin no atiende las alertas de sus ordenes ni de su cuenta.
--
-- El tope por comprador lo aprobo Pedro el 14-dic-2026: el vendedor teclea lo que le dicta el
-- comprador, asi que un solo comprador no debe poder dejarlo sin cobros.
--
-- NO SE APLICA SIN 20261222110000_pagos_eventos_una_vez: las dos en la misma ventana, en cualquier
-- orden. Reactivar una cuenta solo dura si releer un pago ya anotado no cuenta otra vez, y eso lo hace
-- aquella. Al reves no hace falta: aquella puede ir sola.
--
-- FRENO. Las tres que se reemplazan parten de los cuerpos de 20261217090200 y 20261217090400. Si los
-- vivos son otros, se detiene sin aplicar nada: hay que rehacer el cambio sobre la definicion viva.
--
-- Sin BEGIN/COMMIT: scripts/apply-migration.mjs envuelve el archivo.
-- Reversion: docs/rollback/20261222100000_pagos_tope_de_codigos_rollback.sql

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     record;
  v_md5 text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.validar_codigo_entrega(uuid, text)',         '2aafd919f123cab9c0fa78456c6c13f4'),
      ('public.pagos_desvincular_cuenta(uuid, uuid, text)', '804fa904193b24caf1011c1591fe9c17'),
      ('public.pagos_atender_alerta(uuid, uuid, text)',     'c290e5e7df9d94ccdc55773b1e111608')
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

-- Desde cuando cuentan los fallos de codigo del vendedor: la ultima reactivacion, o NULL si nunca la
-- hubo. Sin GRANT al cliente: el vendedor no la lee (service_role si, por su SELECT de tabla).
ALTER TABLE public.pagos_cuentas_vendedor ADD COLUMN codigos_contados_desde timestamptz;

-- El vendedor teclea el codigo. Incorrecto: no lanza (B24), suma el intento, bloquea 15 min al 5o y
-- 10o, congela al 10o y suspende la cuenta con 20 fallos en 30 dias, hasta 5 por comprador (una orden
-- cuyo comprador se dio de baja cuenta por su lado). Correcto: captura_pendiente y una operacion
-- capturar por el monto autorizado.
CREATE OR REPLACE FUNCTION public.validar_codigo_entrega(p_orden_id uuid, p_codigo text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor     uuid;
  v_orden     public.ordenes_pago%ROWTYPE;
  v_cuenta    public.pagos_cuentas_vendedor%ROWTYPE;
  v_codigo    public.ordenes_codigo_entrega%ROWTYPE;
  v_digitos   text;
  v_fallos    integer;
  v_bloqueo   timestamptz;
  v_congelado boolean;
  v_op        uuid;
BEGIN
  v_actor := (SELECT auth.uid());
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'pagos: sin sesion' USING ERRCODE = '42501', HINT = 'no_autorizado';
  END IF;
  IF vicino_guard.cuenta_suspendida() THEN
    RAISE EXCEPTION 'pagos: cuenta suspendida' USING ERRCODE = '42501', HINT = 'cuenta_suspendida';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ordenes_pago o WHERE o.id = p_orden_id AND o.seller_id = v_actor) THEN
    RAISE EXCEPTION 'pagos: orden no disponible' USING ERRCODE = 'PT404', HINT = 'orden_no_disponible';
  END IF;
  v_orden := public.pagos_bloquear_orden(p_orden_id);
  IF v_orden.id IS NULL OR v_orden.seller_id IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'pagos: orden no disponible' USING ERRCODE = 'PT404', HINT = 'orden_no_disponible';
  END IF;
  IF v_orden.estado <> 'autorizada' THEN
    RAISE EXCEPTION 'pagos: orden no autorizada' USING ERRCODE = 'PT409', HINT = 'orden_no_autorizada';
  END IF;

  -- Nunca se cobra con otra cuenta que la de la orden (Review Focus 4).
  SELECT * INTO v_cuenta FROM public.pagos_cuentas_vendedor cv WHERE cv.user_id = v_actor FOR UPDATE;
  IF NOT FOUND OR v_cuenta.proveedor IS DISTINCT FROM v_orden.proveedor
     OR v_cuenta.cuenta_externa_id IS DISTINCT FROM v_orden.cuenta_externa_id THEN
    RAISE EXCEPTION 'pagos: otra cuenta' USING ERRCODE = 'PT409', HINT = 'cuenta_no_coincide';
  END IF;
  IF v_cuenta.estado <> 'activa' OR NOT v_cuenta.puede_cobrar THEN
    RAISE EXCEPTION 'pagos: cobro suspendido' USING ERRCODE = 'PT409', HINT = 'cobro_suspendido';
  END IF;

  -- Solo digitos: los de ancho completo cuentan; espacios y guiones se van.
  v_digitos := regexp_replace(
    translate(coalesce(p_codigo, ''),
      chr(65296) || chr(65297) || chr(65298) || chr(65299) || chr(65300)
        || chr(65301) || chr(65302) || chr(65303) || chr(65304) || chr(65305),
      '0123456789'),
    '[^0-9]', '', 'g');
  IF char_length(v_digitos) <> 6 THEN
    RAISE EXCEPTION 'pagos: codigo invalido' USING ERRCODE = 'PT422', HINT = 'codigo_invalido';
  END IF;

  SELECT * INTO v_codigo FROM public.ordenes_codigo_entrega c WHERE c.orden_id = p_orden_id FOR UPDATE;
  IF NOT FOUND OR v_codigo.codigo_hmac IS NULL THEN
    RAISE EXCEPTION 'pagos: sin codigo' USING ERRCODE = 'PT409', HINT = 'sin_codigo';
  END IF;
  IF v_codigo.vence_at <= now() THEN
    RAISE EXCEPTION 'pagos: codigo vencido' USING ERRCODE = 'PT409', HINT = 'codigo_vencido';
  END IF;
  IF v_codigo.congelado THEN
    RAISE EXCEPTION 'pagos: codigo congelado' USING ERRCODE = 'PT409', HINT = 'codigo_congelado';
  END IF;
  IF v_codigo.bloqueado_hasta IS NOT NULL AND v_codigo.bloqueado_hasta > now() THEN
    RAISE EXCEPTION 'pagos: codigo bloqueado' USING ERRCODE = 'PT409', HINT = 'codigo_bloqueado';
  END IF;

  IF public.pagos_hmac_codigo(p_orden_id, v_digitos) IS DISTINCT FROM v_codigo.codigo_hmac THEN
    v_fallos    := v_codigo.intentos_fallidos + 1;
    v_bloqueo   := CASE WHEN v_fallos % 5 = 0 THEN now() + interval '15 minutes' ELSE v_codigo.bloqueado_hasta END;
    v_congelado := v_fallos >= 10;
    UPDATE public.ordenes_codigo_entrega
       SET intentos_fallidos = v_fallos, bloqueado_hasta = v_bloqueo, congelado = v_congelado
     WHERE orden_id = p_orden_id;
    INSERT INTO public.ordenes_historial (orden_id, de, a, evento, actor_id)
    VALUES (p_orden_id, NULL, NULL, 'codigo.fallido', v_actor);

    IF v_cuenta.estado <> 'suspendida' AND (
         SELECT coalesce(sum(least(f.n, 5)), 0)
           FROM (SELECT count(*) AS n
                   FROM public.ordenes_historial h
                   JOIN public.ordenes_pago o ON o.id = h.orden_id
                  WHERE o.seller_id = v_actor AND h.evento = 'codigo.fallido'
                    AND h.creado_at > greatest(now() - interval '30 days', v_cuenta.codigos_contados_desde)
                  GROUP BY coalesce(o.buyer_id, o.id)) f) >= 20 THEN
      UPDATE public.pagos_cuentas_vendedor
         SET estado = 'suspendida', suspendida_motivo = 'codigos_fallidos', actualizada_at = now()
       WHERE id = v_cuenta.id;
      PERFORM public.pagos_alertar('vendedor_suspendido', NULL, v_cuenta.id,
        jsonb_build_object('motivo', 'codigos_fallidos'));
    END IF;

    RETURN jsonb_build_object('ok', false, 'motivo', 'codigo_incorrecto',
      'intentos_restantes', CASE WHEN v_congelado OR v_fallos % 5 = 0 THEN 0 ELSE 5 - v_fallos % 5 END,
      'bloqueado_hasta', CASE WHEN v_bloqueo > now() THEN v_bloqueo END,
      'congelado', v_congelado);
  END IF;

  UPDATE public.ordenes_codigo_entrega
     SET codigo_hmac = NULL, verificado_at = now()
   WHERE orden_id = p_orden_id;
  PERFORM public.pagos_cambiar_estado(p_orden_id, 'autorizada', 'captura_pendiente', 'codigo.verificado', v_actor);
  v_op := public.pagos_crear_operacion(p_orden_id, 'capturar', v_orden.monto_autorizado, v_actor);
  RETURN jsonb_build_object('ok', true, 'operacion_id', v_op);
END
$$;

-- Levanta la suspension de un vendedor. Queda 'activa' si el proveedor la deja cobrar, 'restringida' si
-- aun no, y 'pendiente' si no tiene cuenta vinculada (para que de de alta otra). Atiende la alerta de
-- la suspension; las alertas de una orden se quedan para la decision de esa orden.
CREATE FUNCTION public.pagos_reactivar_cuenta(p_actor_id uuid, p_user_id uuid, p_nota text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cuenta public.pagos_cuentas_vendedor%ROWTYPE;
  v_estado text;
BEGIN
  PERFORM public.pagos_exigir_admin(p_actor_id, p_nota);
  IF p_actor_id = p_user_id THEN
    RAISE EXCEPTION 'pagos: el admin es parte' USING ERRCODE = '42501', HINT = 'admin_es_parte';
  END IF;
  IF p_user_id IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pagos:vendedor:' || p_user_id::text, 0));
  END IF;
  SELECT * INTO v_cuenta FROM public.pagos_cuentas_vendedor cv WHERE cv.user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pagos: cuenta no disponible' USING ERRCODE = 'PT404', HINT = 'cuenta_no_disponible';
  END IF;
  IF v_cuenta.estado <> 'suspendida' THEN
    RAISE EXCEPTION 'pagos: estado no permite' USING ERRCODE = 'PT409', HINT = 'estado_no_permite';
  END IF;

  v_estado := CASE WHEN v_cuenta.cuenta_externa_id IS NULL THEN 'pendiente'
                   WHEN v_cuenta.puede_cobrar THEN 'activa'
                   ELSE 'restringida' END;
  UPDATE public.pagos_cuentas_vendedor
     SET estado = v_estado, suspendida_motivo = NULL, codigos_contados_desde = now(), actualizada_at = now()
   WHERE id = v_cuenta.id;
  UPDATE public.pagos_alertas
     SET atendida_at = now(), atendida_por = p_actor_id, nota = btrim(p_nota)
   WHERE cuenta_id = v_cuenta.id AND tipo = 'vendedor_suspendido' AND atendida_at IS NULL;

  INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (p_actor_id, 'pagos.pagos_reactivar_cuenta', 'pagos_cuenta', p_user_id::text,
          jsonb_build_object('estado', v_estado, 'motivo', v_cuenta.suspendida_motivo, 'nota', btrim(p_nota)));

  RETURN jsonb_build_object('estado', v_estado);
END
$$;

-- Suelta la cuenta del proveedor para que el vendedor vincule otra (C4). Una cuenta suspendida lo
-- sigue estando: la suspension solo la levanta pagos_reactivar_cuenta.
CREATE OR REPLACE FUNCTION public.pagos_desvincular_cuenta(p_actor_id uuid, p_user_id uuid, p_nota text)
RETURNS void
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
     SET cuenta_externa_id = NULL, puede_cobrar = false,
         estado = CASE WHEN estado = 'suspendida' THEN estado ELSE 'pendiente' END,
         vinculaciones = vinculaciones + 1, actualizada_at = now()
   WHERE id = v_cuenta.id;

  INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (p_actor_id, 'pagos.pagos_desvincular_cuenta', 'pagos_cuenta', p_user_id::text,
          jsonb_build_object('estado_anterior', v_cuenta.estado, 'nota', btrim(p_nota)));
END
$$;

-- Una alerta ya atendida cuenta como no disponible: no se pisa la nota.
CREATE OR REPLACE FUNCTION public.pagos_atender_alerta(p_actor_id uuid, p_alerta_id uuid, p_nota text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_alerta public.pagos_alertas%ROWTYPE;
BEGIN
  PERFORM public.pagos_exigir_admin(p_actor_id, p_nota);
  SELECT * INTO v_alerta FROM public.pagos_alertas a WHERE a.id = p_alerta_id AND a.atendida_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pagos: alerta no disponible' USING ERRCODE = 'PT404', HINT = 'alerta_no_disponible';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ordenes_pago o
              WHERE o.id = v_alerta.orden_id AND p_actor_id IN (o.buyer_id, o.seller_id))
     OR EXISTS (SELECT 1 FROM public.pagos_cuentas_vendedor cv
                 WHERE cv.id = v_alerta.cuenta_id AND cv.user_id = p_actor_id) THEN
    RAISE EXCEPTION 'pagos: el admin es parte' USING ERRCODE = '42501', HINT = 'admin_es_parte';
  END IF;
  UPDATE public.pagos_alertas
     SET atendida_at = now(), atendida_por = p_actor_id, nota = btrim(p_nota)
   WHERE id = v_alerta.id;

  INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (p_actor_id, 'pagos.pagos_atender_alerta', 'pagos_alerta', p_alerta_id::text,
          jsonb_build_object('tipo', v_alerta.tipo, 'orden_id', v_alerta.orden_id, 'nota', btrim(p_nota)));
END
$$;

-- CREATE OR REPLACE conserva los permisos de las otras tres.
REVOKE ALL ON FUNCTION public.pagos_reactivar_cuenta(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pagos_reactivar_cuenta(uuid, uuid, text) TO service_role;

DO $verify$
DECLARE
  f      record;
  rol    text;
  v_debe boolean;
BEGIN
  FOR f IN SELECT * FROM (VALUES
      ('public.validar_codigo_entrega(uuid, text)',         'authenticated'),
      ('public.pagos_reactivar_cuenta(uuid, uuid, text)',   'service_role'),
      ('public.pagos_desvincular_cuenta(uuid, uuid, text)', 'service_role'),
      ('public.pagos_atender_alerta(uuid, uuid, text)',     'service_role')
    ) t(firma, para)
  LOOP
    FOREACH rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      v_debe := rol = f.para;
      IF has_function_privilege(rol, f.firma, 'EXECUTE') <> v_debe THEN
        RAISE EXCEPTION 'pagos: EXECUTE de % sobre % debe ser %', rol, f.firma, v_debe;
      END IF;
    END LOOP;
    IF (SELECT NOT p.prosecdef OR p.proconfig IS NULL OR NOT ('search_path=""' = ANY (p.proconfig))
          FROM pg_catalog.pg_proc p WHERE p.oid = f.firma::regprocedure) THEN
      RAISE EXCEPTION 'pagos: % sin SECURITY DEFINER o sin search_path vacio', f.firma;
    END IF;
  END LOOP;

  FOREACH rol IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_column_privilege(rol, 'public.pagos_cuentas_vendedor', 'codigos_contados_desde', 'SELECT') THEN
      RAISE EXCEPTION 'pagos: % lee codigos_contados_desde', rol;
    END IF;
  END LOOP;
END
$verify$;
