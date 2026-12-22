-- Pago al recibir: cada evento del buzon se aplica una vez y el dinero ya anotado no se repite.
--
--   aplicar_evento_pago            con eventoId (la fila del buzon) se aplica una sola vez, aunque se
--                                  vuelva a procesar. Sin el, como hasta ahora.
--   pagos_reconciliar_pago         una captura o una anulacion fuera de banda ya anotada no cuenta otra
--                                  vez como nueva; un reembolso fuera de banda se anota aunque haya otro
--                                  pendiente por mas monto. Lo perdido en contracargos se suma a lo que
--                                  dice el proveedor antes de comparar, porque el no lo cuenta. De una
--                                  captura fuera de banda se devuelve solo lo que falta. Un contracargo
--                                  que llega antes que la captura vale igual que si llegara despues.
--   pagos_datos_operacion          por lo mismo, da lo reembolsado sin lo perdido en contracargos. Un
--                                  reembolso pendiente pide a lo mas lo que falta por devolver, y con eso
--                                  pagos_reconciliar_pago lo da por hecho.
--   pagos_disputa_abierta          nueva, interna: la orden tiene un reclamo o un contracargo abierto.
--                                  Mientras lo tenga, no vuelve de en_disputa a cobrada.
--   registrar_resultado_operacion  una operacion que sigue pendiente espera cada vez mas (hasta 30 min),
--                                  y su alerta se devuelve solo cuando se abre.
--
-- Va con supabase/functions: Edge manda eventoId desde esta version. El orden da igual, porque el Edge
-- anterior no lo manda y la base anterior lo ignora.
--
-- FRENO. Las cuatro que se reemplazan parten de los cuerpos de 20261217090300. Si los vivos son otros, se
-- detiene sin aplicar nada: hay que rehacer el cambio sobre la definicion viva.
--
-- Sin BEGIN/COMMIT: scripts/apply-migration.mjs envuelve el archivo.
-- Reversion: docs/rollback/20261222110000_pagos_eventos_una_vez_rollback.sql

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     record;
  v_md5 text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.pagos_reconciliar_pago(uuid, jsonb, text, uuid)',        '8a0bc76650a77abb5b1d6234232d6762'),
      ('public.pagos_datos_operacion(uuid)',                            '1bcd9334c717007de37e5912b4209766'),
      ('public.registrar_resultado_operacion(uuid, text, jsonb, text)', '8f1710485c9c5bc26b52d66ae9cc266a'),
      ('public.aplicar_evento_pago(jsonb)',                             'a5133a6c7723645b5785547d22365095')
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

-- La orden tiene un reclamo o un contracargo sin cerrar: aun no puede volver a cobrada.
CREATE FUNCTION public.pagos_disputa_abierta(p_orden_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.ordenes_reclamos r WHERE r.orden_id = p_orden_id AND r.estado = 'abierto')
      OR EXISTS (SELECT 1 FROM public.pagos_contracargos c WHERE c.orden_id = p_orden_id AND c.estado = 'abierto')
$$;

-- Reconciliacion de un pago (contrato, pasos 1 a 5), con la orden ya
-- bloqueada por quien llama (pagos_bloquear_orden). El estado del pago
-- releido manda sobre el tipo del evento. Devuelve {aplicado, motivo,
-- estado, alerta}; motivo 'repetido' cuando no hubo nada que hacer.
CREATE OR REPLACE FUNCTION public.pagos_reconciliar_pago(p_orden_id uuid, p_pago jsonb, p_evento text,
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
  v_perdido     bigint;
  v_devolver    boolean := false;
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
          -- El contracargo puede llegar antes que la captura: queda en disputa, igual que si llegara despues.
          IF public.pagos_disputa_abierta(p_orden_id) THEN
            PERFORM public.pagos_cambiar_estado(p_orden_id, 'cobrada', 'en_disputa', 'contracargo.abierto');
          END IF;
        END IF;
      END IF;
      v_hizo := true;
    ELSIF (v_orden.monto_capturado = 0 OR v_orden.monto_capturado < least(v_capturado, v_orden.monto_autorizado))
          AND NOT EXISTS (SELECT 1 FROM public.pagos_operaciones op
                           WHERE op.orden_id = p_orden_id AND op.tipo = 'capturar' AND op.estado = 'ok') THEN
      -- Fuera de banda: nadie de VICINO pidio esta captura. La que ya esta anotada no se repite.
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
      v_devolver := NOT v_verificado AND v_orden.monto_capturado > 0;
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
    ELSIF v_orden.estado IN ('cancelada', 'expirada')
          OR (v_orden.monto_capturado = 0 AND EXISTS (
                SELECT 1 FROM public.ordenes_historial h
                 WHERE h.orden_id = p_orden_id AND h.evento = 'pago.fuera_de_banda')) THEN
      NULL;  -- la orden ya cerro, o la bitacora ya tiene esta anulacion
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
      ELSE
        -- Sin cambio de estado: solo la fila que la deja anotada.
        INSERT INTO public.ordenes_historial (orden_id, evento) VALUES (p_orden_id, 'pago.fuera_de_banda');
      END IF;
      PERFORM public.pagos_fuera_de_banda(p_orden_id, p_evento);
      v_alerta := 'fuera_de_banda';
      v_hizo := true;
    END IF;
  END IF;

  -- 5. Reembolsos. Lo perdido en contracargos ya esta en monto_reembolsado y el proveedor no lo cuenta.
  SELECT * INTO v_orden FROM public.ordenes_pago o WHERE o.id = p_orden_id;
  v_perdido := (SELECT coalesce(sum(coalesce(c.monto, v_orden.monto_capturado)), 0) FROM public.pagos_contracargos c
                 WHERE c.orden_id = p_orden_id AND c.estado = 'perdido');
  IF v_orden.monto_reembolsado < least(v_orden.monto_capturado, v_perdido) THEN
    -- Se perdio antes de anotar la captura: se anota junto con ella, y tampoco es un reembolso.
    UPDATE public.ordenes_pago SET monto_reembolsado = least(monto_capturado, v_perdido), actualizada_at = now()
     WHERE id = p_orden_id RETURNING * INTO v_orden;
    IF v_orden.monto_reembolsado = v_orden.monto_capturado AND v_orden.estado IN ('cobrada', 'en_disputa') THEN
      PERFORM public.pagos_cambiar_estado(p_orden_id, v_orden.estado, 'reembolsada', 'contracargo.perdido');
    END IF;
  END IF;
  v_monto := least(v_orden.monto_capturado, v_reembolsado + v_perdido);
  IF v_monto > v_orden.monto_reembolsado THEN
    SELECT * INTO v_op FROM public.pagos_operaciones op
     WHERE op.orden_id = p_orden_id AND op.tipo = 'reembolsar' AND op.estado = 'pendiente' FOR UPDATE;
    -- El pendiente es, a lo mas, por lo que falta: lo mismo que pagos_datos_operacion le da a Edge.
    IF FOUND AND v_monto >= least(v_orden.monto_capturado, v_orden.monto_reembolsado + v_op.monto) THEN
      UPDATE public.pagos_operaciones
         SET estado = 'ok', resuelta_at = now(), respuesta = respuesta || jsonb_build_object('estado_pago', v_estado_pago)
       WHERE id = v_op.id;
      UPDATE public.ordenes_pago SET monto_reembolsado = v_monto, actualizada_at = now()
       WHERE id = p_orden_id RETURNING * INTO v_orden;
      IF v_orden.monto_reembolsado = v_orden.monto_capturado AND v_orden.estado IN ('cobrada', 'en_disputa') THEN
        PERFORM public.pagos_cambiar_estado(p_orden_id, v_orden.estado, 'reembolsada', 'reembolso.confirmado');
      ELSIF v_orden.estado = 'en_disputa' AND NOT public.pagos_disputa_abierta(p_orden_id) THEN
        PERFORM public.pagos_cambiar_estado(p_orden_id, 'en_disputa', 'cobrada', 'reembolso.confirmado');
      END IF;
      v_hizo := true;
    ELSE
      -- Fuera de banda: nadie de VICINO lo pidio, o es menor que el que esta pendiente (no es ese).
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

  -- Una captura fuera de banda sin codigo verificado se devuelve, menos lo que el paso 5 ya anoto.
  IF v_devolver THEN
    SELECT * INTO v_orden FROM public.ordenes_pago o WHERE o.id = p_orden_id;
    IF v_orden.monto_reembolsado < v_orden.monto_capturado THEN
      PERFORM public.pagos_crear_operacion(p_orden_id, 'reembolsar',
        v_orden.monto_capturado - v_orden.monto_reembolsado, NULL, interval '0');
    ELSIF v_orden.estado = 'en_disputa' THEN
      PERFORM public.pagos_cambiar_estado(p_orden_id, 'en_disputa', 'reembolsada', 'reembolso.confirmado');
    END IF;
  END IF;

  RETURN jsonb_build_object('aplicado', v_hizo,
    'motivo', coalesce(v_motivo, CASE WHEN v_hizo THEN NULL ELSE 'repetido' END),
    'estado', (SELECT o.estado FROM public.ordenes_pago o WHERE o.id = p_orden_id),
    'alerta', v_alerta);
END
$$;

CREATE OR REPLACE FUNCTION public.pagos_datos_operacion(p_operacion_id uuid)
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
  -- monto, el de un reembolso, a lo mas lo que falta: el vendedor o el banco pudieron devolver una parte
  -- despues de pedirlo, y el proveedor rechaza lo que se pasa. monto_reembolsado, sin lo perdido en
  -- contracargos: Edge lo compara con el del proveedor, que no lo cuenta. Con todo devuelto van enteros: ya
  -- no hay reembolso que dar por hecho.
  SELECT jsonb_build_object('operacion_id', op.id, 'tipo', op.tipo, 'estado', op.estado, 'monto',
           CASE WHEN op.tipo = 'reembolsar' AND o.monto_reembolsado < o.monto_capturado
                THEN least(op.monto, o.monto_capturado - o.monto_reembolsado) ELSE op.monto END,
           'intentos', op.intentos, 'creada_at', op.creada_at, 'orden_id', o.id, 'proveedor', o.proveedor,
           'cuenta_externa_id', o.cuenta_externa_id, 'pago_externo_id', o.pago_externo_id,
           'monto_capturado', o.monto_capturado, 'monto_reembolsado', o.monto_reembolsado
             - CASE WHEN o.monto_reembolsado < o.monto_capturado THEN (
                 SELECT coalesce(sum(c.monto), 0) FROM public.pagos_contracargos c
                  WHERE c.orden_id = o.id AND c.estado = 'perdido') ELSE 0 END)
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

CREATE OR REPLACE FUNCTION public.registrar_resultado_operacion(p_operacion_id uuid, p_resultado text,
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
      IF public.pagos_alertar('inconsistencia', v_orden_id, NULL,
           jsonb_build_object('operacion', v_op.tipo, 'estado_pago', p_pago->>'estado')) THEN
        v_alerta := coalesce(v_alerta, 'inconsistencia');
      END IF;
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

  END IF;

  -- Sigue pendiente (no se sabe si hubo efecto, o un ok que el pago no refleja): otro intento, cada vez
  -- mas tarde. El exponente se topa en 5 (2^5 pasa de 30 min): sin tope no cabe en un entero.
  IF v_op.estado = 'pendiente' THEN
    UPDATE public.pagos_operaciones
       SET siguiente_intento_at = now() + make_interval(mins => least(power(2, least(intentos, 5))::integer, 30))
     WHERE id = p_operacion_id RETURNING * INTO v_op;
    IF v_op.intentos >= 10 THEN
      IF public.pagos_alertar('operacion_atascada', v_orden_id, NULL,
           jsonb_build_object('operacion_id', p_operacion_id, 'tipo', v_op.tipo)) THEN
        v_alerta := coalesce(v_alerta, 'operacion_atascada');
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object('estado_orden', (SELECT o.estado FROM public.ordenes_pago o WHERE o.id = v_orden_id),
    'estado_operacion', v_op.estado, 'alerta', v_alerta);
END
$$;

-- Aplica un EventoNormalizado (tipos TS, camelCase). Busca la orden por
-- (proveedor, pagoExternoId) y exige la misma cuenta; si no, no toca nada y el
-- evento sigue en el buzon.
CREATE OR REPLACE FUNCTION public.aplicar_evento_pago(p_evento jsonb)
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
  v_buzon     public.pagos_eventos%ROWTYPE;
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

  -- La fila del buzon se aplica una vez: su candado dura hasta el final y queda procesada en esta misma
  -- transaccion. Sin eventoId es una relectura (sincronizar), que no sale del buzon.
  IF p_evento ? 'eventoId' THEN
    IF coalesce(p_evento->>'eventoId', '') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'pagos: evento invalido' USING ERRCODE = 'PT422', HINT = 'evento_invalido';
    END IF;
    SELECT * INTO v_buzon FROM public.pagos_eventos e
     WHERE e.id = (p_evento->>'eventoId')::uuid AND e.proveedor = v_proveedor AND e.tipo = v_tipo
       AND e.cuenta_externa_id = v_cuenta FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'pagos: evento invalido' USING ERRCODE = 'PT422', HINT = 'evento_invalido';
    END IF;
    IF v_buzon.procesado_at IS NOT NULL THEN
      RETURN jsonb_build_object('aplicado', false, 'motivo', 'repetido', 'orden_id', NULL, 'estado', NULL,
        'alerta', NULL);
    END IF;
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
    PERFORM public.pagos_marcar_evento(v_buzon.id, true);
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
  PERFORM public.pagos_marcar_evento(v_buzon.id, true);  -- sin eventoId, el id es NULL y no toca nada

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
      IF v_orden.estado = 'en_disputa' AND v_orden.monto_capturado > 0
         AND NOT public.pagos_disputa_abierta(v_orden_id) THEN
        PERFORM public.pagos_cambiar_estado(v_orden_id, 'en_disputa', 'cobrada', 'contracargo.ganado');
      END IF;
    ELSE
      UPDATE public.ordenes_pago
         SET monto_reembolsado = least(monto_capturado,
               monto_reembolsado + coalesce(v_monto_cc, v_fila.monto, monto_capturado)),
             actualizada_at = now()
       WHERE id = v_orden_id RETURNING * INTO v_orden;
      IF v_orden.monto_reembolsado = v_orden.monto_capturado AND v_orden.estado IN ('cobrada', 'en_disputa') THEN
        PERFORM public.pagos_cambiar_estado(v_orden_id, v_orden.estado, 'reembolsada', 'contracargo.perdido');
      ELSIF v_orden.estado = 'en_disputa' AND v_orden.monto_capturado > 0
            AND NOT public.pagos_disputa_abierta(v_orden_id) THEN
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

-- CREATE OR REPLACE conserva los permisos de las otras cuatro.
REVOKE ALL ON FUNCTION public.pagos_disputa_abierta(uuid) FROM PUBLIC, anon, authenticated, service_role;

DO $verify$
DECLARE
  f   record;
  rol text;
BEGIN
  FOR f IN SELECT * FROM (VALUES
      ('public.pagos_disputa_abierta(uuid)',                            false),
      ('public.pagos_reconciliar_pago(uuid, jsonb, text, uuid)',        false),
      ('public.pagos_datos_operacion(uuid)',                            true),
      ('public.registrar_resultado_operacion(uuid, text, jsonb, text)', true),
      ('public.aplicar_evento_pago(jsonb)',                             true)
    ) t(firma, servicio)
  LOOP
    FOREACH rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(rol, f.firma, 'EXECUTE') <> (rol = 'service_role' AND f.servicio) THEN
        RAISE EXCEPTION 'pagos: EXECUTE de % sobre % no es el esperado', rol, f.firma;
      END IF;
    END LOOP;
    IF (SELECT NOT p.prosecdef OR p.proconfig IS NULL OR NOT ('search_path=""' = ANY (p.proconfig))
          FROM pg_catalog.pg_proc p WHERE p.oid = f.firma::regprocedure) THEN
      RAISE EXCEPTION 'pagos: % sin SECURITY DEFINER o sin search_path vacio', f.firma;
    END IF;
  END LOOP;
END
$verify$;
