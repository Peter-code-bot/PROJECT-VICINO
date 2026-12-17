-- Pago al recibir, RPC de servicio (T-04 de openspec/changes/2026-12-06-pago-al-recibir/tasks.md).
--
-- Solo service_role (las Edge Functions con la llave secreta), y cada una
-- empieza comprobando el claim de servicio (canal_de_servidor):
--   cuentas    pagos_datos_cuenta, pagos_registrar_cuenta, pagos_actualizar_cuenta
--   reserva    pagos_iniciar_reserva, pagos_registrar_reserva
--   lectura    pagos_datos_orden, pagos_datos_operacion
--   resultado  registrar_resultado_operacion
--   eventos    pagos_registrar_evento, aplicar_evento_pago, pagos_marcar_evento,
--              pagos_tomar_eventos
--   trabajador pagos_tomar_operaciones, vencer_ordenes, pagos_registrar_latido,
--              pagos_purgar_eventos
-- Internas nuevas, sin EXECUTE salvo el dueno:
--   pagos_reconciliar_pago  "Reconciliacion de un pago" del contrato.
--   pagos_pago_valido       forma de un PagoNormalizado (camelCase, tipos TS).
--   pagos_hint_seguro       lo que se guarda de un codigo del proveedor.
--   pagos_autorizar         pendiente_pago -> autorizada con sus plazos.
--   pagos_fuera_de_banda    suspende la cuenta de la orden y alerta.
--
-- Nada del proveedor se guarda tal cual: en respuesta, error y detalle solo
-- van hints (^[a-z][a-z0-9_]*$, si no 'otro') y estados del pago.
--
-- Sin BEGIN/COMMIT: scripts/apply-migration.mjs envuelve el archivo.
-- Reversion: docs/rollback/20261217090300_pagos_rpc_servicio_rollback.sql

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Internas
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.pagos_hint_seguro(p_texto text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE WHEN p_texto IS NULL THEN NULL
              WHEN p_texto ~ '^[a-z][a-z0-9_]{0,59}$' THEN p_texto
              ELSE 'otro' END
$$;

-- PagoNormalizado: estado conocido, montos enteros no negativos, tresDS y
-- captureBefore texto o null (captureBefore, una fecha), porVencimiento booleano.
CREATE FUNCTION public.pagos_pago_valido(p_pago jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  k text;
BEGIN
  IF p_pago IS NULL OR jsonb_typeof(p_pago) <> 'object'
     OR coalesce(p_pago->>'estado', '') NOT IN ('requiere_pago', 'requiere_captura', 'capturado', 'anulado') THEN
    RETURN false;
  END IF;
  FOREACH k IN ARRAY ARRAY['capturable', 'capturado', 'reembolsado'] LOOP
    IF jsonb_typeof(p_pago->k) IS DISTINCT FROM 'number' OR (p_pago->>k)::numeric < 0
       OR (p_pago->>k)::numeric <> trunc((p_pago->>k)::numeric) OR (p_pago->>k)::numeric > 2147483647 THEN
      RETURN false;
    END IF;
  END LOOP;
  IF coalesce(jsonb_typeof(p_pago->'tresDS'), 'null') NOT IN ('string', 'null')
     OR coalesce(jsonb_typeof(p_pago->'captureBefore'), 'null') NOT IN ('string', 'null')
     OR coalesce(jsonb_typeof(p_pago->'porVencimiento'), 'null') NOT IN ('boolean', 'null') THEN
    RETURN false;
  END IF;
  IF p_pago->>'captureBefore' IS NOT NULL THEN
    PERFORM (p_pago->>'captureBefore')::timestamptz;
  END IF;
  RETURN true;
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END
$$;

-- pendiente_pago -> autorizada: autorizada_at, entregar_antes_de (+72 h),
-- capture_before del proveedor y vence_autorizacion_at = least(+96 h,
-- capture_before - 6 h). El aviso pago_apartado lo pone pagos_cambiar_estado.
CREATE FUNCTION public.pagos_autorizar(p_orden_id uuid, p_capture_before timestamptz, p_evento text)
RETURNS public.ordenes_pago
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.ordenes_pago
     SET autorizada_at         = now(),
         entregar_antes_de     = now() + interval '72 hours',
         capture_before        = p_capture_before,
         vence_autorizacion_at = least(now() + interval '96 hours',
                                       coalesce(p_capture_before - interval '6 hours', now() + interval '96 hours'))
   WHERE id = p_orden_id AND estado = 'pendiente_pago';
  RETURN public.pagos_cambiar_estado(p_orden_id, 'pendiente_pago', 'autorizada', p_evento);
END
$$;

-- Movimiento de dinero que VICINO no pidio: la cuenta que cobra la orden queda
-- suspendida (fuera_de_banda) y hay una alerta abierta para la orden.
CREATE FUNCTION public.pagos_fuera_de_banda(p_orden_id uuid, p_evento text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cuenta uuid;
BEGIN
  UPDATE public.pagos_cuentas_vendedor cv
     SET estado = 'suspendida',
         suspendida_motivo = CASE WHEN cv.estado = 'suspendida' THEN cv.suspendida_motivo ELSE 'fuera_de_banda' END,
         actualizada_at = now()
    FROM public.ordenes_pago o
   WHERE o.id = p_orden_id AND cv.proveedor = o.proveedor AND cv.cuenta_externa_id = o.cuenta_externa_id
  RETURNING cv.id INTO v_cuenta;
  PERFORM public.pagos_alertar('fuera_de_banda', p_orden_id, v_cuenta,
    jsonb_build_object('evento', public.pagos_hint_seguro(replace(p_evento, '.', '_'))));
END
$$;

-- Reconciliacion de un pago (contrato, pasos 1 a 5), con la orden ya
-- bloqueada por quien llama (pagos_bloquear_orden). El estado del pago
-- releido manda sobre el tipo del evento. Devuelve {aplicado, motivo,
-- estado, alerta}; motivo 'repetido' cuando no hubo nada que hacer.
CREATE FUNCTION public.pagos_reconciliar_pago(p_orden_id uuid, p_pago jsonb, p_evento text,
  p_operacion_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_orden       public.ordenes_pago%ROWTYPE;
  v_op          public.pagos_operaciones%ROWTYPE;
  v_estado_pago text;
  v_capturable  integer;
  v_capturado   integer;
  v_reembolsado integer;
  v_tres        text;
  v_cb          timestamptz;
  v_vencido     boolean;
  v_verificado  boolean;
  v_hizo        boolean := false;
  v_motivo      text;
  v_alerta      text;
  v_monto       integer;
BEGIN
  IF NOT public.pagos_pago_valido(p_pago) THEN
    RAISE EXCEPTION 'pagos: pago invalido' USING ERRCODE = 'PT422', HINT = 'evento_invalido';
  END IF;
  SELECT * INTO v_orden FROM public.ordenes_pago o WHERE o.id = p_orden_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pagos: orden no disponible' USING ERRCODE = 'PT404', HINT = 'orden_no_disponible';
  END IF;

  v_estado_pago := p_pago->>'estado';
  v_capturable  := (p_pago->>'capturable')::numeric::integer;
  v_capturado   := (p_pago->>'capturado')::numeric::integer;
  v_reembolsado := (p_pago->>'reembolsado')::numeric::integer;
  v_tres        := p_pago->>'tresDS';
  v_cb          := (p_pago->>'captureBefore')::timestamptz;
  v_vencido     := coalesce((p_pago->>'porVencimiento')::boolean, false);
  v_verificado  := EXISTS (SELECT 1 FROM public.ordenes_codigo_entrega c
                            WHERE c.orden_id = p_orden_id AND c.verificado_at IS NOT NULL);

  IF v_estado_pago = 'requiere_pago' THEN
    -- 1. Fallo de pago del comprador.
    IF p_evento = 'reserva.fallida' AND v_orden.estado = 'pendiente_pago' THEN
      UPDATE public.ordenes_pago SET intentos_pago_fallidos = intentos_pago_fallidos + 1, actualizada_at = now()
       WHERE id = p_orden_id RETURNING * INTO v_orden;
      INSERT INTO public.ordenes_historial (orden_id, evento) VALUES (p_orden_id, 'reserva.fallida');
      IF v_orden.intentos_pago_fallidos >= 5 THEN
        PERFORM public.pagos_cambiar_estado(p_orden_id, 'pendiente_pago', 'cancelada', 'orden.cancelada', NULL,
          jsonb_build_object('motivo', 'pagos_fallidos'));
        IF v_orden.pago_externo_id IS NOT NULL THEN
          PERFORM public.pagos_crear_operacion(p_orden_id, 'anular', v_orden.monto_autorizado, NULL, interval '0');
        END IF;
      END IF;
      v_hizo := true;
    END IF;

  ELSIF v_estado_pago = 'requiere_captura' THEN
    -- 2. Autorizado y sin capturar.
    IF v_orden.estado = 'pendiente_pago' THEN
      IF v_capturable = v_orden.monto_autorizado AND v_tres IN ('authenticated', 'attempt_acknowledged') THEN
        PERFORM public.pagos_autorizar(p_orden_id, v_cb, 'reserva.autorizada');
      ELSE
        INSERT INTO public.ordenes_historial (orden_id, evento, datos)
        VALUES (p_orden_id, 'reserva.rechazada', jsonb_build_object('motivo',
          CASE WHEN v_capturable <> v_orden.monto_autorizado THEN 'monto' ELSE 'tres_ds' END));
        PERFORM public.pagos_cambiar_estado(p_orden_id, 'pendiente_pago', 'cancelada', 'orden.cancelada', NULL,
          jsonb_build_object('motivo', 'reserva_rechazada'));
        IF v_orden.pago_externo_id IS NOT NULL THEN
          PERFORM public.pagos_crear_operacion(p_orden_id, 'anular', v_orden.monto_autorizado, NULL, interval '0');
        END IF;
      END IF;
      v_hizo := true;
    ELSIF v_orden.estado IN ('cancelada', 'expirada') THEN
      IF NOT EXISTS (SELECT 1 FROM public.pagos_operaciones op
                      WHERE op.orden_id = p_orden_id AND op.tipo = 'anular' AND op.estado IN ('pendiente', 'ok')) THEN
        PERFORM public.pagos_crear_operacion(p_orden_id, 'anular', v_orden.monto_autorizado, NULL, interval '0');
        v_motivo := 'anulada_tarde';
        v_hizo := true;
      END IF;
    ELSIF v_orden.estado IN ('cobrada', 'reembolsada') THEN
      PERFORM public.pagos_alertar('inconsistencia', p_orden_id, NULL,
        jsonb_build_object('estado_pago', v_estado_pago));
      v_alerta := 'inconsistencia';
      v_hizo := true;
    END IF;

  ELSIF v_estado_pago = 'capturado' THEN
    -- 3. Capturado.
    SELECT * INTO v_op FROM public.pagos_operaciones op
     WHERE op.orden_id = p_orden_id AND op.tipo = 'capturar' AND op.estado = 'pendiente' FOR UPDATE;
    IF FOUND THEN
      UPDATE public.pagos_operaciones
         SET estado = 'ok', resuelta_at = now(), respuesta = respuesta || jsonb_build_object('estado_pago', v_estado_pago)
       WHERE id = v_op.id;
      UPDATE public.ordenes_pago
         SET monto_capturado = least(v_capturado, monto_autorizado), actualizada_at = now()
       WHERE id = p_orden_id RETURNING * INTO v_orden;
      IF v_orden.monto_capturado > 0 THEN
        IF v_orden.estado = 'captura_fallida' THEN
          v_orden := public.pagos_cambiar_estado(p_orden_id, 'captura_fallida', 'captura_pendiente', 'captura.confirmada');
        END IF;
        IF v_orden.estado IN ('captura_pendiente', 'en_disputa') THEN
          PERFORM public.pagos_cambiar_estado(p_orden_id, v_orden.estado, 'cobrada', 'captura.confirmada');
        END IF;
      END IF;
      v_hizo := true;
    ELSIF NOT EXISTS (SELECT 1 FROM public.pagos_operaciones op
                       WHERE op.orden_id = p_orden_id AND op.tipo = 'capturar' AND op.estado = 'ok') THEN
      -- Fuera de banda: nadie de VICINO pidio esta captura.
      UPDATE public.ordenes_pago
         SET monto_capturado = least(v_capturado, monto_autorizado), actualizada_at = now()
       WHERE id = p_orden_id RETURNING * INTO v_orden;
      IF v_orden.estado = 'pendiente_pago' THEN
        v_orden := public.pagos_autorizar(p_orden_id, v_cb, 'pago.fuera_de_banda');
      END IF;
      IF v_orden.estado IN ('autorizada', 'captura_fallida', 'cobrada') THEN
        PERFORM public.pagos_cambiar_estado(p_orden_id, v_orden.estado, 'en_disputa', 'pago.fuera_de_banda');
      END IF;
      PERFORM public.pagos_fuera_de_banda(p_orden_id, p_evento);
      v_alerta := 'fuera_de_banda';
      SELECT * INTO v_orden FROM public.ordenes_pago o WHERE o.id = p_orden_id;
      IF NOT v_verificado AND v_orden.monto_capturado - v_orden.monto_reembolsado > 0 THEN
        PERFORM public.pagos_crear_operacion(p_orden_id, 'reembolsar',
          v_orden.monto_capturado - v_orden.monto_reembolsado, NULL, interval '0');
      END IF;
      v_hizo := true;
    END IF;

  ELSE
    -- 4. Anulado.
    SELECT * INTO v_op FROM public.pagos_operaciones op
     WHERE op.orden_id = p_orden_id AND op.tipo = 'anular' AND op.estado = 'pendiente' FOR UPDATE;
    IF FOUND THEN
      UPDATE public.pagos_operaciones
         SET estado = 'ok', resuelta_at = now(), respuesta = respuesta || jsonb_build_object('estado_pago', v_estado_pago)
       WHERE id = v_op.id;
      v_hizo := true;
    ELSIF v_orden.estado IN ('cancelada', 'expirada') THEN
      NULL;
    ELSIF v_vencido THEN
      -- La autorizacion vencio en el proveedor (B25): no es fuera de banda.
      IF v_orden.estado IN ('autorizada', 'captura_fallida')
         OR (v_orden.estado = 'en_disputa' AND v_orden.monto_capturado = 0) THEN
        PERFORM public.pagos_cambiar_estado(p_orden_id, v_orden.estado, 'cancelada', 'pago.vencido', NULL,
          jsonb_build_object('motivo', 'autorizacion_vencida'));
        IF v_verificado THEN
          PERFORM public.pagos_alertar('autorizacion_vencida', p_orden_id);
          v_alerta := 'autorizacion_vencida';
        END IF;
        v_hizo := true;
      END IF;
    ELSE
      IF v_orden.estado = 'pendiente_pago' THEN
        PERFORM public.pagos_cambiar_estado(p_orden_id, 'pendiente_pago', 'cancelada', 'pago.fuera_de_banda');
      ELSIF v_orden.estado IN ('autorizada', 'captura_fallida') THEN
        PERFORM public.pagos_cambiar_estado(p_orden_id, v_orden.estado, 'en_disputa', 'pago.fuera_de_banda');
      END IF;
      PERFORM public.pagos_fuera_de_banda(p_orden_id, p_evento);
      v_alerta := 'fuera_de_banda';
      v_hizo := true;
    END IF;
  END IF;

  -- 5. Reembolsos.
  SELECT * INTO v_orden FROM public.ordenes_pago o WHERE o.id = p_orden_id;
  IF v_reembolsado > v_orden.monto_reembolsado AND v_orden.monto_capturado > 0 THEN
    v_monto := least(v_reembolsado, v_orden.monto_capturado);
    SELECT * INTO v_op FROM public.pagos_operaciones op
     WHERE op.orden_id = p_orden_id AND op.tipo = 'reembolsar' AND op.estado = 'pendiente' FOR UPDATE;
    IF FOUND THEN
      IF v_reembolsado >= v_orden.monto_reembolsado + v_op.monto THEN
        UPDATE public.pagos_operaciones
           SET estado = 'ok', resuelta_at = now(), respuesta = respuesta || jsonb_build_object('estado_pago', v_estado_pago)
         WHERE id = v_op.id;
        UPDATE public.ordenes_pago SET monto_reembolsado = v_monto, actualizada_at = now()
         WHERE id = p_orden_id RETURNING * INTO v_orden;
        IF v_orden.monto_reembolsado = v_orden.monto_capturado AND v_orden.estado IN ('cobrada', 'en_disputa') THEN
          PERFORM public.pagos_cambiar_estado(p_orden_id, v_orden.estado, 'reembolsada', 'reembolso.confirmado');
        ELSIF v_orden.estado = 'en_disputa' THEN
          PERFORM public.pagos_cambiar_estado(p_orden_id, 'en_disputa', 'cobrada', 'reembolso.confirmado');
        END IF;
        v_hizo := true;
      END IF;
    ELSE
      UPDATE public.ordenes_pago SET monto_reembolsado = v_monto, actualizada_at = now()
       WHERE id = p_orden_id RETURNING * INTO v_orden;
      IF v_orden.estado = 'cobrada' THEN
        PERFORM public.pagos_cambiar_estado(p_orden_id, 'cobrada', 'en_disputa', 'reembolso.fuera_de_banda');
      END IF;
      PERFORM public.pagos_fuera_de_banda(p_orden_id, 'reembolso.fuera_de_banda');
      v_alerta := 'fuera_de_banda';
      v_hizo := true;
    END IF;
  END IF;

  RETURN jsonb_build_object('aplicado', v_hizo,
    'motivo', coalesce(v_motivo, CASE WHEN v_hizo THEN NULL ELSE 'repetido' END),
    'estado', (SELECT o.estado FROM public.ordenes_pago o WHERE o.id = p_orden_id),
    'alerta', v_alerta);
END
$$;

-- ---------------------------------------------------------------------------
-- Cuentas
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.pagos_datos_cuenta(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  RETURN (SELECT jsonb_build_object('id', cv.id, 'habilitado_piloto', cv.habilitado_piloto, 'estado', cv.estado,
            'puede_cobrar', cv.puede_cobrar, 'proveedor', cv.proveedor,
            'cuenta_externa_id', cv.cuenta_externa_id, 'vinculaciones', cv.vinculaciones)
            FROM public.pagos_cuentas_vendedor cv WHERE cv.user_id = p_user_id);
END
$$;

CREATE FUNCTION public.pagos_registrar_cuenta(p_user_id uuid, p_proveedor text, p_cuenta_externa_id text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cuenta public.pagos_cuentas_vendedor%ROWTYPE;
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  IF p_proveedor IS NULL OR p_proveedor NOT IN ('stripe', 'falso') OR coalesce(btrim(p_cuenta_externa_id), '') = '' THEN
    RAISE EXCEPTION 'pagos: cuenta invalida' USING ERRCODE = 'PT422', HINT = 'evento_invalido';
  END IF;
  SELECT * INTO v_cuenta FROM public.pagos_cuentas_vendedor cv WHERE cv.user_id = p_user_id FOR UPDATE;
  IF NOT FOUND OR NOT v_cuenta.habilitado_piloto THEN
    RAISE EXCEPTION 'pagos: cuenta no disponible' USING ERRCODE = 'PT404', HINT = 'cuenta_no_disponible';
  END IF;
  IF v_cuenta.cuenta_externa_id = p_cuenta_externa_id AND v_cuenta.proveedor = p_proveedor THEN
    RETURN;
  END IF;
  IF v_cuenta.cuenta_externa_id IS NOT NULL THEN
    RAISE EXCEPTION 'pagos: cuenta ya vinculada' USING ERRCODE = 'PT409', HINT = 'cuenta_ya_vinculada';
  END IF;
  IF EXISTS (SELECT 1 FROM public.pagos_cuentas_vendedor cv
              WHERE cv.proveedor = p_proveedor AND cv.cuenta_externa_id = p_cuenta_externa_id) THEN
    RAISE EXCEPTION 'pagos: cuenta en uso' USING ERRCODE = 'PT409', HINT = 'cuenta_en_uso';
  END IF;
  UPDATE public.pagos_cuentas_vendedor
     SET proveedor = p_proveedor, cuenta_externa_id = p_cuenta_externa_id, actualizada_at = now()
   WHERE id = v_cuenta.id;
END
$$;

-- Estado que manda el proveedor. Una cuenta 'suspendida' o 'desconectada' es
-- decision de VICINO: el proveedor no la levanta, solo cambia puede_cobrar.
CREATE FUNCTION public.pagos_actualizar_cuenta(p_proveedor text, p_cuenta_externa_id text, p_estado text,
  p_puede_cobrar boolean)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  IF p_estado IS NULL OR p_estado NOT IN ('pendiente', 'activa', 'restringida') OR p_puede_cobrar IS NULL THEN
    RAISE EXCEPTION 'pagos: estado de cuenta invalido' USING ERRCODE = 'PT422', HINT = 'evento_invalido';
  END IF;
  UPDATE public.pagos_cuentas_vendedor cv
     SET estado = CASE WHEN cv.estado IN ('suspendida', 'desconectada') THEN cv.estado ELSE p_estado END,
         puede_cobrar = p_puede_cobrar,
         actualizada_at = now()
   WHERE cv.proveedor = p_proveedor AND cv.cuenta_externa_id = p_cuenta_externa_id
  RETURNING cv.id INTO v_id;
  RETURN v_id IS NOT NULL;
END
$$;

-- ---------------------------------------------------------------------------
-- Reserva
-- ---------------------------------------------------------------------------
-- La operacion 'reservar' es la clave de idempotencia del PaymentIntent:
-- devuelve la pendiente u ok, y crea otra solo si no hay o si la ultima fallo
-- sin pago externo.
CREATE FUNCTION public.pagos_iniciar_reserva(p_orden_id uuid, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_orden  public.ordenes_pago%ROWTYPE;
  v_cuenta public.pagos_cuentas_vendedor%ROWTYPE;
  v_op     public.pagos_operaciones%ROWTYPE;
  v_id     uuid;
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  IF p_user_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.ordenes_pago o WHERE o.id = p_orden_id AND o.buyer_id = p_user_id) THEN
    RAISE EXCEPTION 'pagos: orden no disponible' USING ERRCODE = 'PT404', HINT = 'orden_no_disponible';
  END IF;
  v_orden := public.pagos_bloquear_orden(p_orden_id);
  IF v_orden.id IS NULL OR v_orden.buyer_id IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'pagos: orden no disponible' USING ERRCODE = 'PT404', HINT = 'orden_no_disponible';
  END IF;
  IF v_orden.estado <> 'pendiente_pago' THEN
    RAISE EXCEPTION 'pagos: estado no permite' USING ERRCODE = 'PT409', HINT = 'estado_no_permite';
  END IF;
  SELECT * INTO v_cuenta FROM public.pagos_cuentas_vendedor cv WHERE cv.user_id = v_orden.seller_id;
  IF NOT FOUND OR v_cuenta.proveedor IS DISTINCT FROM v_orden.proveedor
     OR v_cuenta.cuenta_externa_id IS DISTINCT FROM v_orden.cuenta_externa_id
     OR v_cuenta.estado <> 'activa' OR NOT v_cuenta.puede_cobrar THEN
    RAISE EXCEPTION 'pagos: cobro suspendido' USING ERRCODE = 'PT409', HINT = 'cobro_suspendido';
  END IF;

  SELECT * INTO v_op FROM public.pagos_operaciones op
   WHERE op.orden_id = p_orden_id AND op.tipo = 'reservar'
   ORDER BY op.creada_at DESC, op.id DESC LIMIT 1;
  IF NOT FOUND OR (v_op.estado = 'fallo' AND v_orden.pago_externo_id IS NULL) THEN
    v_id := public.pagos_crear_operacion(p_orden_id, 'reservar', v_orden.monto_autorizado, p_user_id);
  ELSE
    v_id := v_op.id;
  END IF;

  RETURN jsonb_build_object('operacion_id', v_id, 'monto', v_orden.monto_autorizado,
    'comision', v_orden.comision_vicino, 'cuenta_externa_id', v_orden.cuenta_externa_id,
    'pago_externo_id', v_orden.pago_externo_id, 'estado_orden', v_orden.estado);
END
$$;

-- Guarda el PaymentIntent de la reserva. Se guarda aunque la orden ya haya
-- vencido: asi una autorizacion tardia encuentra la orden y se anula.
CREATE FUNCTION public.pagos_registrar_reserva(p_operacion_id uuid, p_pago_externo_id text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_orden_id uuid;
  v_orden    public.ordenes_pago%ROWTYPE;
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  SELECT op.orden_id INTO v_orden_id FROM public.pagos_operaciones op
   WHERE op.id = p_operacion_id AND op.tipo = 'reservar';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pagos: operacion no disponible' USING ERRCODE = 'PT404', HINT = 'operacion_no_disponible';
  END IF;
  IF coalesce(btrim(p_pago_externo_id), '') = '' THEN
    RAISE EXCEPTION 'pagos: pago invalido' USING ERRCODE = 'PT422', HINT = 'evento_invalido';
  END IF;
  v_orden := public.pagos_bloquear_orden(v_orden_id);
  IF v_orden.pago_externo_id IS NULL THEN
    BEGIN
      UPDATE public.ordenes_pago SET pago_externo_id = p_pago_externo_id, actualizada_at = now()
       WHERE id = v_orden_id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'pagos: pago ya registrado' USING ERRCODE = 'PT409', HINT = 'pago_ya_registrado';
    END;
  ELSIF v_orden.pago_externo_id <> p_pago_externo_id THEN
    RAISE EXCEPTION 'pagos: pago ya registrado' USING ERRCODE = 'PT409', HINT = 'pago_ya_registrado';
  END IF;
  UPDATE public.pagos_operaciones SET estado = 'ok', resuelta_at = now()
   WHERE id = p_operacion_id AND estado = 'pendiente';
END
$$;

-- ---------------------------------------------------------------------------
-- Lectura
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.pagos_datos_orden(p_orden_id uuid, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_datos jsonb;
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  SELECT jsonb_build_object('estado', o.estado, 'proveedor', o.proveedor, 'cuenta_externa_id', o.cuenta_externa_id,
           'pago_externo_id', o.pago_externo_id, 'monto_autorizado', o.monto_autorizado)
    INTO v_datos
    FROM public.ordenes_pago o
   WHERE o.id = p_orden_id AND p_user_id IS NOT NULL AND p_user_id IN (o.buyer_id, o.seller_id);
  IF v_datos IS NULL THEN
    RAISE EXCEPTION 'pagos: orden no disponible' USING ERRCODE = 'PT404', HINT = 'orden_no_disponible';
  END IF;
  RETURN v_datos;
END
$$;

CREATE FUNCTION public.pagos_datos_operacion(p_operacion_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_datos jsonb;
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  SELECT jsonb_build_object('operacion_id', op.id, 'tipo', op.tipo, 'estado', op.estado, 'monto', op.monto,
           'intentos', op.intentos, 'creada_at', op.creada_at, 'orden_id', o.id, 'proveedor', o.proveedor,
           'cuenta_externa_id', o.cuenta_externa_id, 'pago_externo_id', o.pago_externo_id,
           'monto_capturado', o.monto_capturado, 'monto_reembolsado', o.monto_reembolsado)
    INTO v_datos
    FROM public.pagos_operaciones op
    JOIN public.ordenes_pago o ON o.id = op.orden_id
   WHERE op.id = p_operacion_id;
  IF v_datos IS NULL THEN
    RAISE EXCEPTION 'pagos: operacion no disponible' USING ERRCODE = 'PT404', HINT = 'operacion_no_disponible';
  END IF;
  RETURN v_datos;
END
$$;

-- ---------------------------------------------------------------------------
-- Resultado de una operacion
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.registrar_resultado_operacion(p_operacion_id uuid, p_resultado text,
  p_pago jsonb DEFAULT NULL, p_codigo text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_orden_id uuid;
  v_op       public.pagos_operaciones%ROWTYPE;
  v_r        jsonb;
  v_alerta   text;
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  IF p_resultado IS NULL OR p_resultado NOT IN ('ok', 'rechazo', 'desconocido')
     OR (p_resultado = 'ok' AND NOT public.pagos_pago_valido(p_pago)) THEN
    RAISE EXCEPTION 'pagos: resultado invalido' USING ERRCODE = 'PT422', HINT = 'evento_invalido';
  END IF;
  SELECT op.orden_id INTO v_orden_id FROM public.pagos_operaciones op WHERE op.id = p_operacion_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pagos: operacion no disponible' USING ERRCODE = 'PT404', HINT = 'operacion_no_disponible';
  END IF;

  PERFORM public.pagos_bloquear_orden(v_orden_id);
  SELECT * INTO v_op FROM public.pagos_operaciones op WHERE op.id = p_operacion_id FOR UPDATE;
  IF v_op.estado <> 'pendiente' THEN
    RETURN jsonb_build_object('estado_orden', (SELECT o.estado FROM public.ordenes_pago o WHERE o.id = v_orden_id),
      'estado_operacion', v_op.estado, 'alerta', NULL);
  END IF;

  UPDATE public.pagos_operaciones
     SET intentos = intentos + 1, ultimo_intento_at = now(),
         respuesta = jsonb_strip_nulls(jsonb_build_object('codigo', public.pagos_hint_seguro(p_codigo),
                       'estado_pago', CASE WHEN p_resultado = 'ok' THEN p_pago->>'estado' END))
   WHERE id = p_operacion_id
  RETURNING * INTO v_op;

  IF p_resultado = 'ok' THEN
    v_r := public.pagos_reconciliar_pago(v_orden_id, p_pago, 'operacion.' || v_op.tipo, p_operacion_id);
    v_alerta := v_r->>'alerta';
    SELECT * INTO v_op FROM public.pagos_operaciones op WHERE op.id = p_operacion_id;
    IF v_op.estado = 'pendiente' THEN
      PERFORM public.pagos_alertar('inconsistencia', v_orden_id, NULL,
        jsonb_build_object('operacion', v_op.tipo, 'estado_pago', p_pago->>'estado'));
      v_alerta := 'inconsistencia';
    END IF;

  ELSIF p_resultado = 'rechazo' THEN
    UPDATE public.pagos_operaciones SET estado = 'fallo', resuelta_at = now()
     WHERE id = p_operacion_id RETURNING * INTO v_op;
    IF v_op.tipo = 'capturar' THEN
      IF (SELECT o.estado FROM public.ordenes_pago o WHERE o.id = v_orden_id) = 'captura_pendiente' THEN
        PERFORM public.pagos_cambiar_estado(v_orden_id, 'captura_pendiente', 'captura_fallida', 'captura.rechazada', NULL,
          jsonb_strip_nulls(jsonb_build_object('codigo', public.pagos_hint_seguro(p_codigo))));
      END IF;
      v_alerta := 'captura_fallida';
    ELSIF v_op.tipo = 'anular' THEN
      v_alerta := 'anulacion_fallida';
    ELSIF v_op.tipo = 'reembolsar' THEN
      v_alerta := 'reembolso_fallido';
    END IF;
    IF v_alerta IS NOT NULL THEN
      PERFORM public.pagos_alertar(v_alerta, v_orden_id, NULL,
        jsonb_strip_nulls(jsonb_build_object('operacion_id', p_operacion_id, 'codigo', public.pagos_hint_seguro(p_codigo))));
    END IF;

  ELSE
    UPDATE public.pagos_operaciones
       SET siguiente_intento_at = now() + make_interval(mins => least(power(2, intentos)::integer, 30))
     WHERE id = p_operacion_id RETURNING * INTO v_op;
    IF v_op.intentos >= 10 THEN
      PERFORM public.pagos_alertar('operacion_atascada', v_orden_id, NULL,
        jsonb_build_object('operacion_id', p_operacion_id, 'tipo', v_op.tipo));
      v_alerta := 'operacion_atascada';
    END IF;
  END IF;

  RETURN jsonb_build_object('estado_orden', (SELECT o.estado FROM public.ordenes_pago o WHERE o.id = v_orden_id),
    'estado_operacion', v_op.estado, 'alerta', v_alerta);
END
$$;

-- ---------------------------------------------------------------------------
-- Eventos del proveedor
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.pagos_registrar_evento(p_proveedor text, p_evento_externo_id text, p_tipo text,
  p_cuenta_externa_id text, p_objeto_id text, p_contracargo_id text, p_livemode boolean)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  IF p_proveedor IS NULL OR p_proveedor NOT IN ('stripe', 'falso') OR p_livemode IS NULL
     OR coalesce(btrim(p_evento_externo_id), '') = '' OR coalesce(btrim(p_cuenta_externa_id), '') = ''
     OR coalesce(btrim(p_objeto_id), '') = '' OR p_tipo IS NULL OR p_tipo NOT IN (
       'reserva.autorizada', 'reserva.fallida', 'pago.capturado', 'pago.anulado', 'reembolso.creado',
       'pago.sincronizado', 'contracargo.abierto', 'contracargo.cerrado', 'cuenta.actualizada') THEN
    RAISE EXCEPTION 'pagos: evento invalido' USING ERRCODE = 'PT422', HINT = 'evento_invalido';
  END IF;
  -- Nace arrendado 2 minutos, igual que pagos_tomar_eventos: el webhook ya lo
  -- procesa en segundo plano y el trabajador no debe tomarlo a la vez (si no,
  -- un reserva.fallida contaria dos intentos fallidos).
  INSERT INTO public.pagos_eventos (proveedor, evento_externo_id, tipo, cuenta_externa_id, objeto_id,
    contracargo_id, livemode, siguiente_intento_at)
  VALUES (p_proveedor, p_evento_externo_id, p_tipo, p_cuenta_externa_id, p_objeto_id,
    nullif(btrim(p_contracargo_id), ''), p_livemode, now() + interval '2 minutes')
  ON CONFLICT (proveedor, evento_externo_id) DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

-- Aplica un EventoNormalizado (tipos TS, camelCase). Busca la orden por
-- (proveedor, pagoExternoId) y exige la misma cuenta; si no, no toca nada.
CREATE FUNCTION public.aplicar_evento_pago(p_evento jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tipo      text;
  v_proveedor text;
  v_cuenta    text;
  v_pago_id   text;
  v_contra    jsonb;
  v_orden_id  uuid;
  v_orden     public.ordenes_pago%ROWTYPE;
  v_fila      public.pagos_contracargos%ROWTYPE;
  v_estado_cc text;
  v_monto_cc  integer;
  v_r         jsonb;
  v_hizo      boolean := false;
  v_alerta    text;
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  v_tipo      := p_evento->>'tipo';
  v_proveedor := p_evento->>'proveedor';
  v_cuenta    := p_evento->>'cuentaExternaId';
  v_pago_id   := p_evento->>'pagoExternoId';
  IF p_evento IS NULL OR jsonb_typeof(p_evento) <> 'object'
     OR v_proveedor IS NULL OR v_proveedor NOT IN ('stripe', 'falso')
     OR coalesce(btrim(v_cuenta), '') = ''
     OR v_tipo IS NULL OR v_tipo NOT IN ('reserva.autorizada', 'reserva.fallida', 'pago.capturado', 'pago.anulado',
       'reembolso.creado', 'pago.sincronizado', 'contracargo.abierto', 'contracargo.cerrado', 'cuenta.actualizada') THEN
    RAISE EXCEPTION 'pagos: evento invalido' USING ERRCODE = 'PT422', HINT = 'evento_invalido';
  END IF;

  -- 7. Cuenta del vendedor.
  IF v_tipo = 'cuenta.actualizada' THEN
    IF jsonb_typeof(p_evento->'cuenta') IS DISTINCT FROM 'object'
       OR jsonb_typeof(p_evento->'cuenta'->'puedeCobrar') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'pagos: evento invalido' USING ERRCODE = 'PT422', HINT = 'evento_invalido';
    END IF;
    IF NOT public.pagos_actualizar_cuenta(v_proveedor, v_cuenta, p_evento->'cuenta'->>'estado',
             (p_evento->'cuenta'->>'puedeCobrar')::boolean) THEN
      RETURN jsonb_build_object('aplicado', false, 'motivo', 'cuenta_no_encontrada', 'orden_id', NULL,
        'estado', NULL, 'alerta', NULL);
    END IF;
    RETURN jsonb_build_object('aplicado', true, 'motivo', NULL, 'orden_id', NULL, 'estado', NULL, 'alerta', NULL);
  END IF;

  IF coalesce(btrim(v_pago_id), '') = '' THEN
    RAISE EXCEPTION 'pagos: evento invalido' USING ERRCODE = 'PT422', HINT = 'evento_invalido';
  END IF;
  IF v_tipo LIKE 'contracargo.%' THEN
    v_contra := p_evento->'contracargo';
    IF jsonb_typeof(v_contra) IS DISTINCT FROM 'object' OR coalesce(btrim(v_contra->>'id'), '') = ''
       OR coalesce(v_contra->>'estado', '') NOT IN ('abierto', 'ganado', 'perdido')
       OR coalesce(jsonb_typeof(v_contra->'monto'), 'null') NOT IN ('number', 'null') THEN
      RAISE EXCEPTION 'pagos: evento invalido' USING ERRCODE = 'PT422', HINT = 'evento_invalido';
    END IF;
  ELSIF NOT public.pagos_pago_valido(p_evento->'pago') THEN
    RAISE EXCEPTION 'pagos: evento invalido' USING ERRCODE = 'PT422', HINT = 'evento_invalido';
  END IF;

  SELECT o.id INTO v_orden_id FROM public.ordenes_pago o
   WHERE o.proveedor = v_proveedor AND o.pago_externo_id = v_pago_id AND o.cuenta_externa_id = v_cuenta;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('aplicado', false, 'motivo', 'orden_no_encontrada', 'orden_id', NULL,
      'estado', NULL, 'alerta', NULL);
  END IF;
  v_orden := public.pagos_bloquear_orden(v_orden_id);

  IF v_tipo NOT LIKE 'contracargo.%' THEN
    v_r := public.pagos_reconciliar_pago(v_orden_id, p_evento->'pago', v_tipo, NULL);
    RETURN v_r || jsonb_build_object('orden_id', v_orden_id);
  END IF;

  -- 6. Contracargos.
  v_estado_cc := v_contra->>'estado';
  v_monto_cc  := CASE WHEN jsonb_typeof(v_contra->'monto') = 'number'
                      THEN greatest(round((v_contra->>'monto')::numeric), 0)::integer END;
  SELECT * INTO v_fila FROM public.pagos_contracargos cc
   WHERE cc.proveedor = v_proveedor AND cc.contracargo_externo_id = v_contra->>'id' FOR UPDATE;

  IF v_tipo = 'contracargo.abierto' THEN
    IF NOT FOUND THEN
      INSERT INTO public.pagos_contracargos (orden_id, proveedor, contracargo_externo_id, monto, motivo, estado, fecha_limite)
      VALUES (v_orden_id, v_proveedor, v_contra->>'id', v_monto_cc, public.pagos_hint_seguro(v_contra->>'motivo'),
        'abierto', CASE WHEN v_contra->>'fechaLimite' IS NOT NULL THEN (v_contra->>'fechaLimite')::timestamptz END);
      IF v_orden.estado = 'cobrada' THEN
        PERFORM public.pagos_cambiar_estado(v_orden_id, 'cobrada', 'en_disputa', 'contracargo.abierto');
      END IF;
      PERFORM public.pagos_alertar('contracargo', v_orden_id, NULL, jsonb_build_object('estado', 'abierto'));
      v_alerta := 'contracargo';
      v_hizo := true;
    END IF;
  ELSIF v_estado_cc IN ('ganado', 'perdido') AND (NOT FOUND OR v_fila.estado = 'abierto') THEN
    IF FOUND THEN
      UPDATE public.pagos_contracargos
         SET estado = v_estado_cc, monto = coalesce(v_monto_cc, monto), actualizado_at = now()
       WHERE id = v_fila.id;
    ELSE
      INSERT INTO public.pagos_contracargos (orden_id, proveedor, contracargo_externo_id, monto, motivo, estado)
      VALUES (v_orden_id, v_proveedor, v_contra->>'id', v_monto_cc, public.pagos_hint_seguro(v_contra->>'motivo'),
        v_estado_cc);
    END IF;
    IF v_estado_cc = 'ganado' THEN
      IF v_orden.estado = 'en_disputa' AND v_orden.monto_capturado > 0 AND NOT EXISTS (
           SELECT 1 FROM public.ordenes_reclamos r WHERE r.orden_id = v_orden_id AND r.estado = 'abierto') THEN
        PERFORM public.pagos_cambiar_estado(v_orden_id, 'en_disputa', 'cobrada', 'contracargo.ganado');
      END IF;
    ELSE
      UPDATE public.ordenes_pago
         SET monto_reembolsado = least(monto_capturado, monto_reembolsado + coalesce(v_monto_cc, monto_capturado)),
             actualizada_at = now()
       WHERE id = v_orden_id RETURNING * INTO v_orden;
      IF v_orden.monto_reembolsado = v_orden.monto_capturado AND v_orden.estado IN ('cobrada', 'en_disputa') THEN
        PERFORM public.pagos_cambiar_estado(v_orden_id, v_orden.estado, 'reembolsada', 'contracargo.perdido');
      ELSIF v_orden.estado = 'en_disputa' AND v_orden.monto_capturado > 0 AND NOT EXISTS (
           SELECT 1 FROM public.ordenes_reclamos r WHERE r.orden_id = v_orden_id AND r.estado = 'abierto') THEN
        PERFORM public.pagos_cambiar_estado(v_orden_id, 'en_disputa', 'cobrada', 'contracargo.perdido');
      END IF;
    END IF;
    PERFORM public.pagos_alertar('contracargo', v_orden_id, NULL, jsonb_build_object('estado', v_estado_cc));
    v_alerta := 'contracargo';
    v_hizo := true;
  END IF;

  RETURN jsonb_build_object('aplicado', v_hizo, 'motivo', CASE WHEN v_hizo THEN NULL ELSE 'repetido' END,
    'orden_id', v_orden_id, 'estado', (SELECT o.estado FROM public.ordenes_pago o WHERE o.id = v_orden_id),
    'alerta', v_alerta);
END
$$;

-- No procesado: reintento en 2^intentos min (hasta 60); al 20o, alerta y
-- fuera de la cola. p_error es un hint. Excepcion: cuenta_no_encontrada (un
-- cuenta.actualizada de una cuenta que ningun vendedor vinculo) se da por
-- cumplido al 3er intento, sin alerta: la plataforma recibe eventos de cuentas
-- ajenas y el alta (pagos-alta-vendedor) relee el estado de la cuenta.
CREATE FUNCTION public.pagos_marcar_evento(p_evento_id uuid, p_procesado boolean, p_error text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_intentos integer;
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  IF coalesce(p_procesado, false) THEN
    UPDATE public.pagos_eventos
       SET procesado_at = now(), error = NULL, siguiente_intento_at = NULL
     WHERE id = p_evento_id AND procesado_at IS NULL;
    RETURN;
  END IF;
  IF p_error = 'cuenta_no_encontrada' THEN
    UPDATE public.pagos_eventos
       SET intentos = intentos + 1, error = 'cuenta_no_encontrada',
           procesado_at = CASE WHEN intentos + 1 >= 3 THEN now() END,
           siguiente_intento_at = CASE WHEN intentos + 1 >= 3 THEN NULL
                                       ELSE now() + make_interval(mins => least(power(2, intentos + 1)::integer, 60)) END
     WHERE id = p_evento_id AND procesado_at IS NULL;
    RETURN;
  END IF;
  UPDATE public.pagos_eventos
     SET intentos = intentos + 1,
         error = public.pagos_hint_seguro(p_error),
         siguiente_intento_at = CASE WHEN intentos + 1 >= 20 THEN NULL
                                     ELSE now() + make_interval(mins => least(power(2, intentos + 1)::integer, 60)) END
   WHERE id = p_evento_id AND procesado_at IS NULL
  RETURNING intentos INTO v_intentos;
  IF v_intentos >= 20 THEN
    PERFORM public.pagos_alertar('evento_atascado', NULL, NULL, jsonb_build_object('evento_id', p_evento_id));
  END IF;
END
$$;

-- Arriendo de 2 min: un evento tomado no vuelve a salir mientras otro
-- trabajador lo procesa.
CREATE FUNCTION public.pagos_tomar_eventos(p_limite integer DEFAULT 20)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_res jsonb;
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  WITH tomados AS (
    SELECT e.id FROM public.pagos_eventos e
     WHERE e.procesado_at IS NULL AND e.siguiente_intento_at <= now()
     ORDER BY e.siguiente_intento_at, e.recibido_at
     LIMIT greatest(1, least(coalesce(p_limite, 20), 100))
     FOR UPDATE SKIP LOCKED
  ), arrendados AS (
    UPDATE public.pagos_eventos e SET siguiente_intento_at = now() + interval '2 minutes'
      FROM tomados t WHERE e.id = t.id
    RETURNING e.*
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'proveedor', a.proveedor, 'tipo', a.tipo,
           'cuenta_externa_id', a.cuenta_externa_id, 'objeto_id', a.objeto_id, 'contracargo_id', a.contracargo_id)
           ORDER BY a.recibido_at, a.id), '[]'::jsonb)
    INTO v_res FROM arrendados a;
  RETURN v_res;
END
$$;

-- ---------------------------------------------------------------------------
-- Trabajador
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.pagos_tomar_operaciones(p_limite integer DEFAULT 20)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_res jsonb;
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  WITH tomadas AS (
    SELECT op.id FROM public.pagos_operaciones op
     WHERE op.estado = 'pendiente' AND op.tipo <> 'reservar' AND op.siguiente_intento_at <= now()
     ORDER BY op.siguiente_intento_at, op.creada_at
     LIMIT greatest(1, least(coalesce(p_limite, 20), 100))
     FOR UPDATE SKIP LOCKED
  ), arrendadas AS (
    UPDATE public.pagos_operaciones op SET siguiente_intento_at = now() + interval '2 minutes'
      FROM tomadas t WHERE op.id = t.id
    RETURNING op.*
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('operacion_id', a.id, 'tipo', a.tipo)
           ORDER BY a.creada_at, a.id), '[]'::jsonb)
    INTO v_res FROM arrendadas a;
  RETURN v_res;
END
$$;

-- Vencimientos. Nunca anula una orden con codigo verificado (C3): la escala.
CREATE FUNCTION public.vencer_ordenes()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id        uuid;
  v_orden     public.ordenes_pago%ROWTYPE;
  v_expiradas integer := 0;
  v_canceladas integer := 0;
  v_alertas   integer := 0;
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;

  -- pendiente_pago vencida -> expirada (+ anular si hay pago externo).
  FOR v_id IN SELECT o.id FROM public.ordenes_pago o
               WHERE o.estado = 'pendiente_pago' AND o.pagar_antes_de < now()
               ORDER BY o.pagar_antes_de LIMIT 200 LOOP
    v_orden := public.pagos_bloquear_orden(v_id);
    IF v_orden.estado = 'pendiente_pago' AND v_orden.pagar_antes_de < now() THEN
      PERFORM public.pagos_cambiar_estado(v_id, 'pendiente_pago', 'expirada', 'orden.expirada');
      IF v_orden.pago_externo_id IS NOT NULL THEN
        PERFORM public.pagos_crear_operacion(v_id, 'anular', v_orden.monto_autorizado, NULL, interval '0');
      END IF;
      v_expiradas := v_expiradas + 1;
    END IF;
  END LOOP;

  -- autorizada sin entrega a tiempo -> cancelada + anular.
  FOR v_id IN SELECT o.id FROM public.ordenes_pago o
               WHERE o.estado = 'autorizada' AND o.entregar_antes_de < now()
               ORDER BY o.entregar_antes_de LIMIT 200 LOOP
    v_orden := public.pagos_bloquear_orden(v_id);
    IF v_orden.estado = 'autorizada' AND v_orden.entregar_antes_de < now() AND NOT EXISTS (
         SELECT 1 FROM public.ordenes_codigo_entrega c WHERE c.orden_id = v_id AND c.verificado_at IS NOT NULL) THEN
      PERFORM public.pagos_cambiar_estado(v_id, 'autorizada', 'cancelada', 'entrega.vencida');
      IF v_orden.pago_externo_id IS NOT NULL THEN
        PERFORM public.pagos_crear_operacion(v_id, 'anular', v_orden.monto_autorizado, NULL, interval '0');
      END IF;
      v_canceladas := v_canceladas + 1;
    END IF;
  END LOOP;

  -- captura_pendiente sin cambios hace mas de 10 min: alerta, nunca anula.
  FOR v_id IN SELECT o.id FROM public.ordenes_pago o
               WHERE o.estado = 'captura_pendiente' AND o.actualizada_at < now() - interval '10 minutes' LOOP
    IF public.pagos_alertar('captura_atascada', v_id) THEN
      v_alertas := v_alertas + 1;
    END IF;
  END LOOP;

  -- Viva sin captura y cerca del vencimiento de la autorizacion.
  FOR v_id IN SELECT o.id FROM public.ordenes_pago o
               WHERE o.estado IN ('autorizada', 'captura_pendiente', 'captura_fallida', 'en_disputa')
                 AND o.monto_capturado = 0
                 AND o.vence_autorizacion_at - interval '6 hours' < now() LOOP
    IF public.pagos_alertar('autorizacion_por_vencer', v_id) THEN
      v_alertas := v_alertas + 1;
    END IF;
  END LOOP;

  -- Reservas pendientes de ordenes terminadas: ya no se piden.
  UPDATE public.pagos_operaciones op
     SET estado = 'fallo', resuelta_at = now(), respuesta = op.respuesta || '{"codigo": "orden_cerrada"}'::jsonb
    FROM public.ordenes_pago o
   WHERE o.id = op.orden_id AND op.tipo = 'reservar' AND op.estado = 'pendiente'
     AND o.estado IN ('cancelada', 'expirada', 'reembolsada');

  RETURN jsonb_build_object('expiradas', v_expiradas, 'canceladas', v_canceladas, 'alertas', v_alertas);
END
$$;

CREATE FUNCTION public.pagos_registrar_latido(p_detalle jsonb DEFAULT '{}'::jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  INSERT INTO public.pagos_latido (id, ultimo_at, detalle)
  VALUES (true, now(), coalesce(p_detalle, '{}'::jsonb))
  ON CONFLICT (id) DO UPDATE SET ultimo_at = EXCLUDED.ultimo_at, detalle = EXCLUDED.detalle;
END
$$;

CREATE FUNCTION public.pagos_purgar_eventos()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_n integer;
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  DELETE FROM public.pagos_eventos WHERE procesado_at IS NOT NULL AND procesado_at < now() - interval '90 days';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END
$$;

-- ---------------------------------------------------------------------------
-- Permisos
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.pagos_hint_seguro(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_pago_valido(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_autorizar(uuid, timestamptz, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_fuera_de_banda(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_reconciliar_pago(uuid, jsonb, text, uuid) FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.pagos_datos_cuenta(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_registrar_cuenta(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_actualizar_cuenta(text, text, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_iniciar_reserva(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_registrar_reserva(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_datos_orden(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_datos_operacion(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.registrar_resultado_operacion(uuid, text, jsonb, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_registrar_evento(text, text, text, text, text, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.aplicar_evento_pago(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_marcar_evento(uuid, boolean, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_tomar_eventos(integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_tomar_operaciones(integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.vencer_ordenes() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_registrar_latido(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_purgar_eventos() FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.pagos_datos_cuenta(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.pagos_registrar_cuenta(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.pagos_actualizar_cuenta(text, text, text, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.pagos_iniciar_reserva(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.pagos_registrar_reserva(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.pagos_datos_orden(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.pagos_datos_operacion(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.registrar_resultado_operacion(uuid, text, jsonb, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.pagos_registrar_evento(text, text, text, text, text, text, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.aplicar_evento_pago(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.pagos_marcar_evento(uuid, boolean, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.pagos_tomar_eventos(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.pagos_tomar_operaciones(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.vencer_ordenes() TO service_role;
GRANT EXECUTE ON FUNCTION public.pagos_registrar_latido(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.pagos_purgar_eventos() TO service_role;

-- ---------------------------------------------------------------------------
-- Verificacion
-- ---------------------------------------------------------------------------
DO $verify$
DECLARE
  f   text;
  rol text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.pagos_hint_seguro(text)', 'public.pagos_pago_valido(jsonb)',
    'public.pagos_autorizar(uuid, timestamptz, text)', 'public.pagos_fuera_de_banda(uuid, text)',
    'public.pagos_reconciliar_pago(uuid, jsonb, text, uuid)']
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

  FOREACH f IN ARRAY ARRAY[
    'public.pagos_datos_cuenta(uuid)', 'public.pagos_registrar_cuenta(uuid, text, text)',
    'public.pagos_actualizar_cuenta(text, text, text, boolean)', 'public.pagos_iniciar_reserva(uuid, uuid)',
    'public.pagos_registrar_reserva(uuid, text)', 'public.pagos_datos_orden(uuid, uuid)',
    'public.pagos_datos_operacion(uuid)', 'public.registrar_resultado_operacion(uuid, text, jsonb, text)',
    'public.pagos_registrar_evento(text, text, text, text, text, text, boolean)',
    'public.aplicar_evento_pago(jsonb)', 'public.pagos_marcar_evento(uuid, boolean, text)',
    'public.pagos_tomar_eventos(integer)', 'public.pagos_tomar_operaciones(integer)',
    'public.vencer_ordenes()', 'public.pagos_registrar_latido(jsonb)', 'public.pagos_purgar_eventos()']
  LOOP
    IF NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'pagos: service_role no puede ejecutar %', f;
    END IF;
    FOREACH rol IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_function_privilege(rol, f, 'EXECUTE') THEN
        RAISE EXCEPTION 'pagos: % puede ejecutar %', rol, f;
      END IF;
    END LOOP;
    IF (SELECT NOT p.prosecdef OR p.proconfig IS NULL OR NOT ('search_path=""' = ANY (p.proconfig))
          FROM pg_catalog.pg_proc p WHERE p.oid = f::regprocedure) THEN
      RAISE EXCEPTION 'pagos: % sin SECURITY DEFINER o sin search_path vacio', f;
    END IF;
  END LOOP;

  -- service_role sigue solo leyendo las tablas de pagos: escribe por las RPC.
  FOREACH f IN ARRAY ARRAY['public.ordenes_pago', 'public.pagos_operaciones', 'public.pagos_eventos',
                           'public.pagos_cuentas_vendedor', 'public.pagos_contracargos', 'public.pagos_alertas'] LOOP
    IF has_table_privilege('service_role', f, 'INSERT') OR has_table_privilege('service_role', f, 'UPDATE')
       OR has_table_privilege('service_role', f, 'DELETE') THEN
      RAISE EXCEPTION 'pagos: service_role escribe directo en %', f;
    END IF;
  END LOOP;
END
$verify$;
