-- Pago al recibir: las devoluciones quedan como de verdad pasaron.
--
--   El banco rechaza una devolución después de aceptarla (aviso reembolso.fallido, de refund.failed)
--       Baja lo devuelto, la orden vuelve a revisión y se abre la alerta `reembolso_fallido`, una sola vez. Un admin
--       decide: devolver otra vez o cerrarla. Es la única transición nueva: reembolsada -> en_disputa. Ningún otro aviso
--       baja lo devuelto. Si una disputa ya regresó todo, la orden se queda como está y no se avisa.
--   Una disputa que ya regresó todo el dinero
--       Cierra la devolución que siguiera esperando, sin pedirla: queda en 0, con `codigo` = ya_devuelto y
--       `monto_pedido` con lo que se había pedido.
--   Cada devolución hecha
--       Deja en pagos_operaciones.monto lo que de verdad salió. Si se había pedido más, queda en `monto_pedido`.
--
-- Ni tablas ni columnas nuevas. Las firmas y los permisos son los mismos.
--
-- ORDEN CON LAS FUNCIONES: primero esta migración y después pagos-webhook, pagos-trabajador y pagos-reserva. Con ella y
-- las funciones de antes todo corre igual, solo que nadie manda el aviso nuevo. Al revés, el aviso contesta PT422 y
-- Stripe lo vuelve a mandar. Las tres releen el pago, y tienen que contar igual lo devuelto: si una se queda atrás,
-- puede tomar una devolución rechazada por un reembolso que nadie pidió. Hasta que estén las tres no se activa
-- refund.failed en el destino de Stripe: son 9 eventos.
--
-- FRENO. Parte de los cuerpos de 20261217090100, 20261217090300 y 20261222110000. Si el vivo es otro, no aplica nada.
-- Los que deja esta migración también pasan: se puede repetir.
--
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261231003000_pagos_devoluciones_rollback.sql
-- Prueba: scripts/test-pagos-devoluciones-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     record;
  v_md5 text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.pagos_transicion_valida(text, text)', 'df2b2bd4d332320a50acb9425b602636', 'abd68e1916091dddffbfa417d9f8ac66'),
      ('public.pagos_registrar_evento(text, text, text, text, text, text, boolean)', 'ca156f9e3fff1154dc7e8a47ed2da4c6', 'b1bdb3abb2a5874e074a97bfe4510c46'),
      ('public.pagos_reconciliar_pago(uuid, jsonb, text, uuid)', 'e512121544c0951b7d9ad183072c8184', 'b668bf026b4746ed8a743a177f7ce817'),
      ('public.aplicar_evento_pago(jsonb)', 'a83f7a878d91c13211d76c2764babd9f', '2367aa195c4075f55b2a28c55403a42b')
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

-- Interna. Las 17 de antes y una más: reembolsada -> en_disputa.
CREATE OR REPLACE FUNCTION public.pagos_transicion_valida(p_de text, p_a text)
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
    ('en_disputa',        'reembolsada'),
    ('reembolsada',       'en_disputa')), false)
$$;

-- Un tipo más: reembolso.fallido.
CREATE OR REPLACE FUNCTION public.pagos_registrar_evento(p_proveedor text, p_evento_externo_id text, p_tipo text,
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
       'reembolso.fallido', 'pago.sincronizado', 'contracargo.abierto', 'contracargo.cerrado', 'cuenta.actualizada') THEN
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

-- Interna. Cambia solo el paso 5, el de las devoluciones.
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
  v_salio       integer;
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
    IF v_orden.monto_reembolsado = v_orden.monto_capturado THEN
      -- Ya regreso todo con la disputa: la devolucion que esperaba se cierra sin pedirla.
      UPDATE public.pagos_operaciones op
         SET estado = 'ok', monto = 0, resuelta_at = now(),
             respuesta = op.respuesta || jsonb_build_object('codigo', 'ya_devuelto', 'monto_pedido', op.monto)
       WHERE op.orden_id = p_orden_id AND op.tipo = 'reembolsar' AND op.estado = 'pendiente';
    END IF;
  END IF;
  v_monto := least(v_orden.monto_capturado, v_reembolsado + v_perdido);
  IF v_monto > v_orden.monto_reembolsado THEN
    SELECT * INTO v_op FROM public.pagos_operaciones op
     WHERE op.orden_id = p_orden_id AND op.tipo = 'reembolsar' AND op.estado = 'pendiente' FOR UPDATE;
    -- El pendiente es, a lo mas, por lo que falta: lo mismo que pagos_datos_operacion le da a Edge.
    IF FOUND AND v_monto >= least(v_orden.monto_capturado, v_orden.monto_reembolsado + v_op.monto) THEN
      -- Lo que de verdad salio: lo que el proveedor lleva devuelto, menos lo que ya llevaba.
      v_salio := least(v_op.monto, v_reembolsado - greatest(v_orden.monto_reembolsado - v_perdido, 0));
      UPDATE public.pagos_operaciones
         SET estado = 'ok', monto = v_salio, resuelta_at = now(),
             respuesta = respuesta || jsonb_build_object('estado_pago', v_estado_pago)
               || CASE WHEN v_salio < v_op.monto THEN jsonb_build_object('monto_pedido', v_op.monto) ELSE '{}'::jsonb END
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

  -- El banco rechazo una devolucion despues de aceptarla. Solo este aviso baja lo devuelto: una lectura suelta puede
  -- ser de antes. La orden vuelve a revision para que un admin decida, y se avisa aunque no hubiera nada que bajar. Si
  -- aun asi ya regreso todo (una disputa perdida), no hay nada que decidir.
  IF p_evento = 'reembolso.fallido' THEN
    IF v_monto < v_orden.monto_reembolsado THEN
      v_salio := v_orden.monto_reembolsado - v_monto;
      UPDATE public.ordenes_pago SET monto_reembolsado = v_monto, actualizada_at = now()
       WHERE id = p_orden_id RETURNING * INTO v_orden;
      IF v_orden.estado IN ('cobrada', 'reembolsada') THEN
        PERFORM public.pagos_cambiar_estado(p_orden_id, v_orden.estado, 'en_disputa', 'reembolso.fallido', NULL,
          jsonb_build_object('monto', v_salio));
      ELSE
        INSERT INTO public.ordenes_historial (orden_id, evento, datos)
        VALUES (p_orden_id, 'reembolso.fallido', jsonb_build_object('monto', v_salio));
      END IF;
    END IF;
    IF v_orden.monto_reembolsado < v_orden.monto_capturado
       AND public.pagos_alertar('reembolso_fallido', p_orden_id, NULL, jsonb_build_object('evento', 'reembolso_fallido')) THEN
      v_alerta := coalesce(v_alerta, 'reembolso_fallido');
    END IF;
    v_hizo := true;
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

-- Un tipo más, y la disputa perdida que ya regresó todo cierra la devolución que esperaba.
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
       'reembolso.creado', 'reembolso.fallido', 'pago.sincronizado', 'contracargo.abierto', 'contracargo.cerrado',
       'cuenta.actualizada') THEN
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
      IF v_orden.monto_capturado > 0 AND v_orden.monto_reembolsado = v_orden.monto_capturado THEN
        -- Ya regreso todo con la disputa: la devolucion que esperaba se cierra sin pedirla.
        UPDATE public.pagos_operaciones op
           SET estado = 'ok', monto = 0, resuelta_at = now(),
               respuesta = op.respuesta || jsonb_build_object('codigo', 'ya_devuelto', 'monto_pedido', op.monto)
         WHERE op.orden_id = v_orden_id AND op.tipo = 'reembolsar' AND op.estado = 'pendiente';
      END IF;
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

REVOKE ALL ON FUNCTION public.pagos_transicion_valida(text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_registrar_evento(text, text, text, text, text, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_reconciliar_pago(uuid, jsonb, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.aplicar_evento_pago(jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.pagos_registrar_evento(text, text, text, text, text, text, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.aplicar_evento_pago(jsonb) TO service_role;

DO $verify$
DECLARE
  v record;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.pagos_transicion_valida(text, text)', 'abd68e1916091dddffbfa417d9f8ac66', false, false),
      ('public.pagos_registrar_evento(text, text, text, text, text, text, boolean)', 'b1bdb3abb2a5874e074a97bfe4510c46', true, true),
      ('public.pagos_reconciliar_pago(uuid, jsonb, text, uuid)', 'b668bf026b4746ed8a743a177f7ce817', true, false),
      ('public.aplicar_evento_pago(jsonb)', '2367aa195c4075f55b2a28c55403a42b', true, true)
    ) t(funcion, ahora, como_dueno, del_servidor)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = v.funcion::regprocedure AND p.prosecdef = v.como_dueno
                      AND p.proconfig = ARRAY['search_path=""'] AND md5(replace(p.prosrc, chr(13), '')) = v.ahora
                      AND p.proowner = (SELECT c.relowner FROM pg_catalog.pg_class c
                                         WHERE c.oid = 'public.ordenes_pago'::regclass))
       OR has_function_privilege('anon', v.funcion, 'EXECUTE')
       OR has_function_privilege('authenticated', v.funcion, 'EXECUTE')
       OR has_function_privilege('service_role', v.funcion, 'EXECUTE') IS DISTINCT FROM v.del_servidor THEN
      RAISE EXCEPTION 'pagos: % no quedo como debe', v.funcion;
    END IF;
  END LOOP;
END
$verify$;

NOTIFY pgrst, 'reload schema';
