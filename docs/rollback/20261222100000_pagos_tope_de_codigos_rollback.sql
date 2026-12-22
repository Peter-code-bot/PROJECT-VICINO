-- Reversion de 20261222100000_pagos_tope_de_codigos. Se corre a mano, como postgres.
--
-- Devuelve validar_codigo_entrega al cuerpo de 20261217090200 y pagos_desvincular_cuenta y
-- pagos_atender_alerta a los de 20261217090400. Quita pagos_reactivar_cuenta y la columna
-- codigos_contados_desde: se pierde la fecha de la ultima reactivacion y los fallos de antes vuelven a
-- contar. Revertir antes la web: el boton de reactivar de /admin/pagos llama a la funcion que se quita.
--
-- Sin BEGIN/COMMIT a proposito: scripts/test-pago-al-recibir-sql.ts la corre dentro de su propia
-- transaccion. En psql, envolverla en BEGIN; ... COMMIT;.

SET LOCAL lock_timeout = '5s';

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
  IF v_codigo.bloqueado_hasta IS NOT NULL AND v_codigo.bloqueado_hasta > now() THEN
    RAISE EXCEPTION 'pagos: codigo bloqueado' USING ERRCODE = 'PT409', HINT = 'codigo_bloqueado';
  END IF;
  IF v_codigo.congelado THEN
    RAISE EXCEPTION 'pagos: codigo congelado' USING ERRCODE = 'PT409', HINT = 'codigo_congelado';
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
         SELECT count(*) FROM public.ordenes_historial h
           JOIN public.ordenes_pago o ON o.id = h.orden_id
          WHERE o.seller_id = v_actor AND h.evento = 'codigo.fallido'
            AND h.creado_at > now() - interval '30 days') >= 20 THEN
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

DROP FUNCTION IF EXISTS public.pagos_reactivar_cuenta(uuid, uuid, text);
ALTER TABLE public.pagos_cuentas_vendedor DROP COLUMN IF EXISTS codigos_contados_desde;
