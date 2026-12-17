-- Pago al recibir, RPC de cliente (T-03 de openspec/changes/2026-12-06-pago-al-recibir/tasks.md).
--
-- Para authenticated (y nadie mas; las Edge Functions las llaman con el JWT
-- de la persona):
--   pagos_puede_ofrecer       booleano para la oferta del chat (B4).
--   crear_orden_protegida     crea la orden de una venta (B2, B3, B7, B16).
--   revelar_codigo_entrega    codigo nuevo para el comprador (B23).
--   validar_codigo_entrega    el vendedor teclea el codigo (B24).
--   cancelar_orden            comprador o vendedor, antes de verificar.
--   abrir_reclamo_orden       el comprador reclama (B19, B20).
--   responder_reclamo_orden   el vendedor responde una vez.
-- Internas nuevas, sin EXECUTE salvo el dueno (las reusan T-04 y T-05):
--   pagos_bloquear_orden      orden de bloqueo chat -> venta -> vendedor -> orden.
--   pagos_motivo_no_elegible  primer chequeo de elegibilidad que falla, o NULL.
--   pagos_crear_operacion     una operacion pendiente por orden y tipo.
--
-- Errores: SQLSTATE 42501, PT404, PT409 o PT422 y un HINT del contrato. Un
-- codigo incorrecto no lanza (B24): devuelve {ok: false, ...} para que el
-- contador quede escrito.
--
-- Sin BEGIN/COMMIT: scripts/apply-migration.mjs envuelve el archivo.
-- Reversion: docs/rollback/20261217090200_pagos_rpc_cliente_rollback.sql

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Internas
-- ---------------------------------------------------------------------------

-- Toma los bloqueos en el orden de Global Constraints: lee sin bloqueo chat y
-- venta, bloquea el chat (si hay), la venta (si hay), el candado del vendedor
-- y por ultimo la orden. Devuelve la orden ya bloqueada (id NULL si no existe):
-- quien llama vuelve a comprobar partes y estado sobre ella.
CREATE FUNCTION public.pagos_bloquear_orden(p_orden_id uuid)
RETURNS public.ordenes_pago
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_chat   uuid;
  v_venta  uuid;
  v_seller uuid;
  v_orden  public.ordenes_pago%ROWTYPE;
BEGIN
  SELECT o.chat_id, o.sale_confirmation_id, o.seller_id INTO v_chat, v_venta, v_seller
    FROM public.ordenes_pago o WHERE o.id = p_orden_id;
  IF NOT FOUND THEN
    RETURN v_orden;
  END IF;
  IF v_chat IS NOT NULL THEN
    PERFORM 1 FROM public.chats c WHERE c.id = v_chat FOR UPDATE;
  END IF;
  IF v_venta IS NOT NULL THEN
    PERFORM 1 FROM public.sale_confirmations s WHERE s.id = v_venta FOR UPDATE;
  END IF;
  IF v_seller IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pagos:vendedor:' || v_seller::text, 0));
  END IF;
  SELECT * INTO v_orden FROM public.ordenes_pago o WHERE o.id = p_orden_id FOR UPDATE;
  RETURN v_orden;
END
$$;

-- Los chequeos de crear_orden_protegida que siguen al camino 'repetida', en
-- el orden del contrato: el hint del primero que falla, o NULL. No mira quien
-- llama, bloqueos entre personas, topes ni modo_cobro.
CREATE FUNCTION public.pagos_motivo_no_elegible(p_sale_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_venta  public.sale_confirmations%ROWTYPE;
  v_tipo   text;
  v_cat    text;
  v_cuenta public.pagos_cuentas_vendedor%ROWTYPE;
  v_monto  numeric;
BEGIN
  SELECT * INTO v_venta FROM public.sale_confirmations s WHERE s.id = p_sale_id;
  IF NOT FOUND THEN
    RETURN 'venta_no_disponible';
  END IF;
  IF v_venta.status IS DISTINCT FROM 'pending_confirmation' THEN
    RETURN 'venta_no_pendiente';
  END IF;
  IF NOT (coalesce(v_venta.seller_confirmed, false) AND NOT coalesce(v_venta.buyer_confirmed, false)) THEN
    RETURN 'venta_no_elegible';
  END IF;
  IF v_venta.tipo_entrega IS NOT NULL AND v_venta.tipo_entrega <> 'pickup' THEN
    RETURN 'entrega_no_permitida';
  END IF;

  SELECT p.tipo::text, p.categoria::text INTO v_tipo, v_cat
    FROM public.products_services p WHERE p.id = v_venta.product_id;
  IF v_tipo IS DISTINCT FROM 'producto' OR NOT EXISTS (
       SELECT 1 FROM public.pagos_categorias c WHERE c.slug = v_cat AND c.permitida) THEN
    RETURN 'categoria_no_permitida';
  END IF;

  SELECT * INTO v_cuenta FROM public.pagos_cuentas_vendedor cv WHERE cv.user_id = v_venta.seller_id;
  IF NOT FOUND OR NOT v_cuenta.habilitado_piloto OR NOT EXISTS (
       SELECT 1 FROM public.profiles pr WHERE pr.id = v_venta.seller_id AND NOT pr.is_hidden) THEN
    RETURN 'vendedor_no_habilitado';
  END IF;
  IF v_cuenta.estado <> 'activa' OR NOT v_cuenta.puede_cobrar OR v_cuenta.cuenta_externa_id IS NULL THEN
    RETURN 'cobro_suspendido';
  END IF;

  v_monto := round(v_venta.precio_acordado * 100);
  IF v_monto IS NULL OR v_monto < 1000 OR v_monto > 150000 THEN
    RETURN 'monto_fuera_de_rango';
  END IF;
  RETURN NULL;
END
$$;

-- Una operacion pendiente por (orden, tipo): si ya hay una, devuelve esa. Las
-- que crea un RPC de cliente esperan 2 min para que el trabajador no compita
-- con la peticion que las ejecuta; T-04 y T-05 pasan su propia espera.
CREATE FUNCTION public.pagos_crear_operacion(p_orden_id uuid, p_tipo text, p_monto integer,
  p_actor uuid DEFAULT NULL, p_espera interval DEFAULT interval '2 minutes')
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO public.pagos_operaciones (orden_id, tipo, monto, actor_id, siguiente_intento_at)
  VALUES (p_orden_id, p_tipo, p_monto, p_actor, now() + coalesce(p_espera, interval '0'))
  ON CONFLICT (orden_id, tipo) WHERE estado = 'pendiente' DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    SELECT op.id INTO v_id FROM public.pagos_operaciones op
     WHERE op.orden_id = p_orden_id AND op.tipo = p_tipo AND op.estado = 'pendiente';
  END IF;
  RETURN v_id;
END
$$;

-- ---------------------------------------------------------------------------
-- Oferta en el chat (B4)
-- ---------------------------------------------------------------------------
-- true solo para el comprador de una venta 'directo' que pasaria todos los
-- chequeos de crear_orden_protegida menos los topes. Nunca lanza por datos.
CREATE FUNCTION public.pagos_puede_ofrecer(p_sale_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor uuid;
  v_venta public.sale_confirmations%ROWTYPE;
BEGIN
  v_actor := (SELECT auth.uid());
  IF v_actor IS NULL OR p_sale_id IS NULL OR vicino_guard.cuenta_suspendida() THEN
    RETURN false;
  END IF;
  SELECT * INTO v_venta FROM public.sale_confirmations s WHERE s.id = p_sale_id;
  IF NOT FOUND OR v_venta.buyer_id IS DISTINCT FROM v_actor OR v_venta.modo_cobro <> 'directo'
     OR EXISTS (SELECT 1 FROM public.user_blocks b
                 WHERE (b.blocker_id = v_venta.buyer_id AND b.blocked_id = v_venta.seller_id)
                    OR (b.blocker_id = v_venta.seller_id AND b.blocked_id = v_venta.buyer_id))
     OR EXISTS (SELECT 1 FROM public.ordenes_pago o WHERE o.sale_confirmation_id = p_sale_id) THEN
    RETURN false;
  END IF;
  RETURN public.pagos_motivo_no_elegible(p_sale_id) IS NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END
$$;

-- ---------------------------------------------------------------------------
-- Crear la orden
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crear_orden_protegida(p_sale_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor  uuid;
  v_venta  public.sale_confirmations%ROWTYPE;
  v_orden  public.ordenes_pago%ROWTYPE;
  v_cuenta public.pagos_cuentas_vendedor%ROWTYPE;
  v_hint   text;
  v_monto  integer;
  v_clase  text;
  v_suma   bigint;
BEGIN
  v_actor := (SELECT auth.uid());
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'pagos: sin sesion' USING ERRCODE = '42501', HINT = 'no_autorizado';
  END IF;
  IF vicino_guard.cuenta_suspendida() THEN
    RAISE EXCEPTION 'pagos: cuenta suspendida' USING ERRCODE = '42501', HINT = 'cuenta_suspendida';
  END IF;

  SELECT * INTO v_venta FROM public.sale_confirmations s WHERE s.id = p_sale_id;
  IF NOT FOUND OR v_venta.buyer_id IS DISTINCT FROM v_actor
     OR EXISTS (SELECT 1 FROM public.user_blocks b
                 WHERE (b.blocker_id = v_venta.buyer_id AND b.blocked_id = v_venta.seller_id)
                    OR (b.blocker_id = v_venta.seller_id AND b.blocked_id = v_venta.buyer_id)) THEN
    RAISE EXCEPTION 'pagos: venta no disponible' USING ERRCODE = 'PT404', HINT = 'venta_no_disponible';
  END IF;

  -- Repetida: sin FOR UPDATE, en cualquier estado.
  SELECT * INTO v_orden FROM public.ordenes_pago o WHERE o.sale_confirmation_id = p_sale_id;
  IF FOUND THEN
    RETURN jsonb_build_object('orden_id', v_orden.id, 'estado', v_orden.estado, 'repetida', true);
  END IF;

  -- chat -> venta -> vendedor -> comprador.
  IF v_venta.chat_id IS NOT NULL THEN
    PERFORM 1 FROM public.chats c WHERE c.id = v_venta.chat_id FOR UPDATE;
  END IF;
  SELECT * INTO v_venta FROM public.sale_confirmations s WHERE s.id = p_sale_id FOR UPDATE;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pagos:vendedor:' || v_venta.seller_id::text, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pagos:comprador:' || v_venta.buyer_id::text, 0));

  -- Otra peticion pudo crearla mientras esperabamos.
  SELECT * INTO v_orden FROM public.ordenes_pago o WHERE o.sale_confirmation_id = p_sale_id;
  IF FOUND THEN
    RETURN jsonb_build_object('orden_id', v_orden.id, 'estado', v_orden.estado, 'repetida', true);
  END IF;

  v_hint := public.pagos_motivo_no_elegible(p_sale_id);
  IF v_hint = 'monto_fuera_de_rango' THEN
    RAISE EXCEPTION 'pagos: monto fuera de rango' USING ERRCODE = 'PT422', HINT = v_hint;
  ELSIF v_hint = 'venta_no_disponible' THEN
    RAISE EXCEPTION 'pagos: venta no disponible' USING ERRCODE = 'PT404', HINT = v_hint;
  ELSIF v_hint IS NOT NULL THEN
    RAISE EXCEPTION 'pagos: venta no elegible' USING ERRCODE = 'PT409', HINT = v_hint;
  END IF;

  SELECT * INTO v_cuenta FROM public.pagos_cuentas_vendedor cv WHERE cv.user_id = v_venta.seller_id;
  v_monto := round(v_venta.precio_acordado * 100)::integer;

  -- Topes (B16), en el orden del contrato.
  IF v_cuenta.ventas_protegidas_ok < 5 AND v_monto > 50000 THEN
    RAISE EXCEPTION 'pagos: tope' USING ERRCODE = 'PT409', HINT = 'tope_primeras_ventas';
  END IF;
  SELECT coalesce(sum(o.monto_autorizado), 0) INTO v_suma FROM public.ordenes_pago o
   WHERE o.seller_id = v_venta.seller_id AND o.estado NOT IN ('cancelada', 'expirada')
     AND o.creada_at > now() - interval '7 days';
  IF v_suma + v_monto > 500000 THEN
    RAISE EXCEPTION 'pagos: tope' USING ERRCODE = 'PT409', HINT = 'tope_semanal_vendedor';
  END IF;
  IF (SELECT count(*) FROM public.ordenes_pago o
       WHERE o.buyer_id = v_actor
         AND o.estado IN ('pendiente_pago', 'autorizada', 'captura_pendiente', 'captura_fallida', 'en_disputa')) >= 2 THEN
    RAISE EXCEPTION 'pagos: tope' USING ERRCODE = 'PT409', HINT = 'tope_ordenes_abiertas';
  END IF;
  SELECT coalesce(sum(o.monto_autorizado), 0) INTO v_suma FROM public.ordenes_pago o
   WHERE o.buyer_id = v_actor AND o.estado NOT IN ('cancelada', 'expirada')
     AND o.creada_at > now() - interval '7 days';
  IF v_suma + v_monto > 300000 THEN
    RAISE EXCEPTION 'pagos: tope' USING ERRCODE = 'PT409', HINT = 'tope_semanal_comprador';
  END IF;
  IF (SELECT count(*) FROM public.ordenes_historial h
        JOIN public.ordenes_pago o ON o.id = h.orden_id
       WHERE o.buyer_id = v_actor AND h.evento IN ('reserva.fallida', 'reserva.rechazada')
         AND h.creado_at > now() - interval '24 hours') >= 5 THEN
    RAISE EXCEPTION 'pagos: tope' USING ERRCODE = 'PT409', HINT = 'demasiados_intentos';
  END IF;

  SELECT coalesce(c.clase_plazo, 'general') INTO v_clase
    FROM public.products_services p
    LEFT JOIN public.pagos_categorias c ON c.slug = p.categoria::text
   WHERE p.id = v_venta.product_id;
  v_clase := coalesce(v_clase, 'general');

  INSERT INTO public.ordenes_pago (sale_confirmation_id, buyer_id, seller_id, chat_id, proveedor,
    cuenta_externa_id, estado, clase_plazo, tipo_entrega, monto_producto, monto_autorizado, pagar_antes_de)
  VALUES (p_sale_id, v_venta.buyer_id, v_venta.seller_id, v_venta.chat_id, v_cuenta.proveedor,
    v_cuenta.cuenta_externa_id, 'pendiente_pago', v_clase, 'pickup', v_monto, v_monto,
    now() + CASE v_clase WHEN 'comida' THEN interval '30 minutes' ELSE interval '12 hours' END)
  RETURNING * INTO v_orden;

  PERFORM set_config('vicino.pagos_sistema', 'on', true);
  UPDATE public.sale_confirmations SET modo_cobro = 'protegido' WHERE id = p_sale_id;
  PERFORM set_config('vicino.pagos_sistema', 'off', true);

  INSERT INTO public.ordenes_historial (orden_id, de, a, evento, actor_id)
  VALUES (v_orden.id, NULL, 'pendiente_pago', 'orden.creada', v_actor);

  RETURN jsonb_build_object('orden_id', v_orden.id, 'estado', v_orden.estado, 'repetida', false);
END
$$;

-- ---------------------------------------------------------------------------
-- Codigo de entrega
-- ---------------------------------------------------------------------------
-- Codigo nuevo: reemplaza el anterior, quita congelado y reinicia los
-- intentos del codigo; bloqueado_hasta se respeta (B23). La bitacora anota
-- la revelacion sin el codigo.
CREATE FUNCTION public.revelar_codigo_entrega(p_orden_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor  uuid;
  v_orden  public.ordenes_pago%ROWTYPE;
  v_codigo public.ordenes_codigo_entrega%ROWTYPE;
  v_texto  text;
BEGIN
  v_actor := (SELECT auth.uid());
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'pagos: sin sesion' USING ERRCODE = '42501', HINT = 'no_autorizado';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ordenes_pago o WHERE o.id = p_orden_id AND o.buyer_id = v_actor) THEN
    RAISE EXCEPTION 'pagos: orden no disponible' USING ERRCODE = 'PT404', HINT = 'orden_no_disponible';
  END IF;
  v_orden := public.pagos_bloquear_orden(p_orden_id);
  IF v_orden.id IS NULL OR v_orden.buyer_id IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'pagos: orden no disponible' USING ERRCODE = 'PT404', HINT = 'orden_no_disponible';
  END IF;
  IF v_orden.estado <> 'autorizada' THEN
    RAISE EXCEPTION 'pagos: orden no autorizada' USING ERRCODE = 'PT409', HINT = 'orden_no_autorizada';
  END IF;

  SELECT * INTO v_codigo FROM public.ordenes_codigo_entrega c WHERE c.orden_id = p_orden_id FOR UPDATE;
  IF FOUND AND v_codigo.revelaciones >= 10 THEN
    RAISE EXCEPTION 'pagos: limite de revelaciones' USING ERRCODE = 'PT409', HINT = 'limite_revelaciones';
  END IF;

  v_texto := lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 1000000)::text, 6, '0');
  INSERT INTO public.ordenes_codigo_entrega AS c
    (orden_id, codigo_hmac, vence_at, intentos_fallidos, congelado, revelaciones)
  VALUES (p_orden_id, public.pagos_hmac_codigo(p_orden_id, v_texto), now() + interval '60 minutes', 0, false, 1)
  ON CONFLICT (orden_id) DO UPDATE
    SET codigo_hmac       = EXCLUDED.codigo_hmac,
        vence_at          = EXCLUDED.vence_at,
        intentos_fallidos = 0,
        congelado         = false,
        revelaciones      = c.revelaciones + 1
  RETURNING * INTO v_codigo;

  INSERT INTO public.ordenes_historial (orden_id, de, a, evento, actor_id)
  VALUES (p_orden_id, NULL, NULL, 'codigo.revelado', v_actor);

  RETURN jsonb_build_object('codigo', v_texto, 'vence_at', v_codigo.vence_at,
    'revelaciones_restantes', 10 - v_codigo.revelaciones);
END
$$;

-- El vendedor teclea el codigo. Incorrecto: no lanza (B24), suma el intento,
-- bloquea 15 min al 5o y 10o, congela al 10o y suspende la cuenta con 20
-- fallos en 30 dias sobre sus ordenes. Correcto: captura_pendiente y una
-- operacion capturar por el monto autorizado.
CREATE FUNCTION public.validar_codigo_entrega(p_orden_id uuid, p_codigo text)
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

-- ---------------------------------------------------------------------------
-- Cancelar
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.cancelar_orden(p_orden_id uuid, p_motivo text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor uuid;
  v_orden public.ordenes_pago%ROWTYPE;
  v_op    uuid;
BEGIN
  v_actor := (SELECT auth.uid());
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'pagos: sin sesion' USING ERRCODE = '42501', HINT = 'no_autorizado';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ordenes_pago o
                  WHERE o.id = p_orden_id AND v_actor IN (o.buyer_id, o.seller_id)) THEN
    RAISE EXCEPTION 'pagos: orden no disponible' USING ERRCODE = 'PT404', HINT = 'orden_no_disponible';
  END IF;
  IF p_motivo IS NOT NULL AND p_motivo NOT IN ('cambio_de_planes', 'no_se_presento', 'otro') THEN
    RAISE EXCEPTION 'pagos: motivo invalido' USING ERRCODE = 'PT422', HINT = 'motivo_invalido';
  END IF;

  v_orden := public.pagos_bloquear_orden(p_orden_id);
  IF v_orden.id IS NULL OR v_actor NOT IN (v_orden.buyer_id, v_orden.seller_id) THEN
    RAISE EXCEPTION 'pagos: orden no disponible' USING ERRCODE = 'PT404', HINT = 'orden_no_disponible';
  END IF;

  IF v_orden.estado = 'cancelada' THEN
    SELECT op.id INTO v_op FROM public.pagos_operaciones op
     WHERE op.orden_id = p_orden_id AND op.tipo = 'anular'
     ORDER BY op.creada_at DESC, op.id DESC LIMIT 1;
    RETURN jsonb_build_object('estado', 'cancelada', 'operacion_id', v_op);
  END IF;

  IF NOT (v_orden.estado = 'pendiente_pago'
          OR (v_orden.estado = 'autorizada' AND NOT EXISTS (
                SELECT 1 FROM public.ordenes_codigo_entrega c
                 WHERE c.orden_id = p_orden_id AND c.verificado_at IS NOT NULL))) THEN
    RAISE EXCEPTION 'pagos: estado no permite' USING ERRCODE = 'PT409', HINT = 'estado_no_permite';
  END IF;

  PERFORM public.pagos_cambiar_estado(p_orden_id, v_orden.estado, 'cancelada', 'orden.cancelada', v_actor,
    jsonb_build_object('motivo', coalesce(p_motivo, 'sin_motivo'),
                       'por', CASE WHEN v_actor = v_orden.buyer_id THEN 'comprador' ELSE 'vendedor' END));
  IF v_orden.pago_externo_id IS NOT NULL THEN
    v_op := public.pagos_crear_operacion(p_orden_id, 'anular', v_orden.monto_autorizado, v_actor);
  END IF;
  RETURN jsonb_build_object('estado', 'cancelada', 'operacion_id', v_op);
END
$$;

-- ---------------------------------------------------------------------------
-- Reclamos
-- ---------------------------------------------------------------------------
-- Solo el comprador, en autorizada, captura_fallida o cobrada (hasta
-- reclamo_hasta) (B20). La orden pasa a en_disputa; codigo_en_chat es la
-- marca de la bitacora (B19), evidencia para el admin.
CREATE FUNCTION public.abrir_reclamo_orden(p_orden_id uuid, p_motivo text, p_descripcion text,
  p_evidencia text[] DEFAULT '{}'::text[])
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor     uuid;
  v_orden     public.ordenes_pago%ROWTYPE;
  v_desc      text;
  v_evidencia text[];
  v_patron    text;
  v_ruta      text;
  v_id        uuid;
BEGIN
  v_actor := (SELECT auth.uid());
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'pagos: sin sesion' USING ERRCODE = '42501', HINT = 'no_autorizado';
  END IF;
  SELECT * INTO v_orden FROM public.ordenes_pago o WHERE o.id = p_orden_id;
  IF NOT FOUND OR v_orden.buyer_id IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'pagos: orden no disponible' USING ERRCODE = 'PT404', HINT = 'orden_no_disponible';
  END IF;

  IF p_motivo IS NULL OR p_motivo NOT IN ('no_recibido', 'no_coincide', 'danado', 'otro') THEN
    RAISE EXCEPTION 'pagos: motivo invalido' USING ERRCODE = 'PT422', HINT = 'motivo_invalido';
  END IF;
  v_desc := btrim(p_descripcion);
  IF v_desc IS NULL OR char_length(v_desc) NOT BETWEEN 10 AND 1000 THEN
    RAISE EXCEPTION 'pagos: descripcion invalida' USING ERRCODE = 'PT422', HINT = 'descripcion_invalida';
  END IF;
  v_evidencia := coalesce(p_evidencia, '{}'::text[]);
  IF cardinality(v_evidencia) > 3
     OR cardinality(v_evidencia) <> (SELECT count(DISTINCT e) FROM unnest(v_evidencia) e) THEN
    RAISE EXCEPTION 'pagos: evidencia invalida' USING ERRCODE = 'PT422', HINT = 'evidencia_invalida';
  END IF;
  IF cardinality(v_evidencia) > 0 THEN
    IF v_orden.chat_id IS NULL THEN
      RAISE EXCEPTION 'pagos: evidencia invalida' USING ERRCODE = 'PT422', HINT = 'evidencia_invalida';
    END IF;
    v_patron := '^' || v_orden.chat_id::text || '/' || v_actor::text
      || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$';
    FOREACH v_ruta IN ARRAY v_evidencia LOOP
      IF v_ruta IS NULL OR v_ruta !~ v_patron OR NOT EXISTS (
           SELECT 1 FROM storage.objects so WHERE so.bucket_id = 'chat-media' AND so.name = v_ruta) THEN
        RAISE EXCEPTION 'pagos: evidencia invalida' USING ERRCODE = 'PT422', HINT = 'evidencia_invalida';
      END IF;
    END LOOP;
  END IF;

  v_orden := public.pagos_bloquear_orden(p_orden_id);
  IF v_orden.id IS NULL OR v_orden.buyer_id IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'pagos: orden no disponible' USING ERRCODE = 'PT404', HINT = 'orden_no_disponible';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ordenes_reclamos r WHERE r.orden_id = p_orden_id AND r.estado = 'abierto') THEN
    RAISE EXCEPTION 'pagos: reclamo abierto' USING ERRCODE = 'PT409', HINT = 'reclamo_ya_abierto';
  END IF;
  IF v_orden.estado NOT IN ('autorizada', 'captura_fallida', 'cobrada') THEN
    RAISE EXCEPTION 'pagos: estado no permite' USING ERRCODE = 'PT409', HINT = 'estado_no_permite';
  END IF;
  IF v_orden.estado = 'cobrada' AND (v_orden.reclamo_hasta IS NULL OR now() > v_orden.reclamo_hasta) THEN
    RAISE EXCEPTION 'pagos: fuera de plazo' USING ERRCODE = 'PT409', HINT = 'reclamo_fuera_de_plazo';
  END IF;

  PERFORM public.pagos_cambiar_estado(p_orden_id, v_orden.estado, 'en_disputa', 'reclamo.abierto', v_actor,
    jsonb_build_object('motivo', p_motivo));
  INSERT INTO public.ordenes_reclamos (orden_id, motivo, descripcion, evidencia, codigo_en_chat, responder_hasta)
  VALUES (p_orden_id, p_motivo, v_desc, v_evidencia,
    EXISTS (SELECT 1 FROM public.ordenes_historial h WHERE h.orden_id = p_orden_id AND h.evento = 'codigo_en_chat'),
    now() + CASE v_orden.clase_plazo WHEN 'comida' THEN interval '2 hours' ELSE interval '24 hours' END)
  RETURNING id INTO v_id;
  PERFORM public.pagos_alertar('reclamo_abierto', p_orden_id, NULL, jsonb_build_object('reclamo_id', v_id));
  RETURN v_id;
END
$$;

CREATE FUNCTION public.responder_reclamo_orden(p_reclamo_id uuid, p_respuesta text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor   uuid;
  v_orden   uuid;
  v_reclamo public.ordenes_reclamos%ROWTYPE;
  v_resp    text;
BEGIN
  v_actor := (SELECT auth.uid());
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'pagos: sin sesion' USING ERRCODE = '42501', HINT = 'no_autorizado';
  END IF;
  SELECT r.orden_id INTO v_orden FROM public.ordenes_reclamos r
    JOIN public.ordenes_pago o ON o.id = r.orden_id
   WHERE r.id = p_reclamo_id AND o.seller_id = v_actor;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pagos: reclamo no disponible' USING ERRCODE = 'PT404', HINT = 'reclamo_no_disponible';
  END IF;

  IF (public.pagos_bloquear_orden(v_orden)).seller_id IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'pagos: reclamo no disponible' USING ERRCODE = 'PT404', HINT = 'reclamo_no_disponible';
  END IF;
  SELECT * INTO v_reclamo FROM public.ordenes_reclamos r WHERE r.id = p_reclamo_id FOR UPDATE;
  IF v_reclamo.estado <> 'abierto' THEN
    RAISE EXCEPTION 'pagos: reclamo cerrado' USING ERRCODE = 'PT409', HINT = 'reclamo_cerrado';
  END IF;
  IF v_reclamo.respuesta IS NOT NULL THEN
    RAISE EXCEPTION 'pagos: ya respondido' USING ERRCODE = 'PT409', HINT = 'reclamo_ya_respondido';
  END IF;
  IF v_reclamo.responder_hasta IS NOT NULL AND now() > v_reclamo.responder_hasta THEN
    RAISE EXCEPTION 'pagos: fuera de plazo' USING ERRCODE = 'PT409', HINT = 'respuesta_fuera_de_plazo';
  END IF;
  v_resp := btrim(p_respuesta);
  IF v_resp IS NULL OR char_length(v_resp) NOT BETWEEN 10 AND 1000 THEN
    RAISE EXCEPTION 'pagos: respuesta invalida' USING ERRCODE = 'PT422', HINT = 'respuesta_invalida';
  END IF;

  UPDATE public.ordenes_reclamos SET respuesta = v_resp, respondido_at = now() WHERE id = p_reclamo_id;
  INSERT INTO public.ordenes_historial (orden_id, de, a, evento, actor_id)
  VALUES (v_orden, NULL, NULL, 'reclamo.respondido', v_actor);
END
$$;

-- ---------------------------------------------------------------------------
-- Permisos: Supabase da EXECUTE a todos por defecto; se quita y se da justo.
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.pagos_bloquear_orden(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_motivo_no_elegible(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_crear_operacion(uuid, text, integer, uuid, interval)
  FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.pagos_puede_ofrecer(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.crear_orden_protegida(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.revelar_codigo_entrega(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.validar_codigo_entrega(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.cancelar_orden(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.abrir_reclamo_orden(uuid, text, text, text[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.responder_reclamo_orden(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.pagos_puede_ofrecer(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.crear_orden_protegida(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.revelar_codigo_entrega(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.validar_codigo_entrega(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancelar_orden(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.abrir_reclamo_orden(uuid, text, text, text[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.responder_reclamo_orden(uuid, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- Verificacion
-- ---------------------------------------------------------------------------
DO $verify$
DECLARE
  f   text;
  rol text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.pagos_bloquear_orden(uuid)',
    'public.pagos_motivo_no_elegible(uuid)',
    'public.pagos_crear_operacion(uuid, text, integer, uuid, interval)']
  LOOP
    FOREACH rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(rol, f, 'EXECUTE') THEN
        RAISE EXCEPTION 'pagos: % puede ejecutar %', rol, f;
      END IF;
    END LOOP;
  END LOOP;

  FOREACH f IN ARRAY ARRAY[
    'public.pagos_puede_ofrecer(uuid)',
    'public.crear_orden_protegida(uuid)',
    'public.revelar_codigo_entrega(uuid)',
    'public.validar_codigo_entrega(uuid, text)',
    'public.cancelar_orden(uuid, text)',
    'public.abrir_reclamo_orden(uuid, text, text, text[])',
    'public.responder_reclamo_orden(uuid, text)']
  LOOP
    IF NOT has_function_privilege('authenticated', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'pagos: authenticated no puede ejecutar %', f;
    END IF;
    FOREACH rol IN ARRAY ARRAY['anon', 'service_role'] LOOP
      IF has_function_privilege(rol, f, 'EXECUTE') THEN
        RAISE EXCEPTION 'pagos: % puede ejecutar %', rol, f;
      END IF;
    END LOOP;
  END LOOP;

  FOREACH f IN ARRAY ARRAY[
    'public.pagos_bloquear_orden(uuid)', 'public.pagos_motivo_no_elegible(uuid)',
    'public.pagos_crear_operacion(uuid, text, integer, uuid, interval)',
    'public.pagos_puede_ofrecer(uuid)', 'public.crear_orden_protegida(uuid)',
    'public.revelar_codigo_entrega(uuid)', 'public.validar_codigo_entrega(uuid, text)',
    'public.cancelar_orden(uuid, text)', 'public.abrir_reclamo_orden(uuid, text, text, text[])',
    'public.responder_reclamo_orden(uuid, text)']
  LOOP
    IF (SELECT NOT p.prosecdef OR p.proconfig IS NULL OR NOT ('search_path=""' = ANY (p.proconfig))
          FROM pg_catalog.pg_proc p WHERE p.oid = f::regprocedure) THEN
      RAISE EXCEPTION 'pagos: % sin SECURITY DEFINER o sin search_path vacio', f;
    END IF;
  END LOOP;

  -- Lo que authenticated ve de las tablas de pagos no cambia con esta migracion.
  IF has_table_privilege('authenticated', 'public.ordenes_codigo_entrega', 'SELECT')
     OR has_table_privilege('authenticated', 'public.pagos_operaciones', 'SELECT')
     OR has_column_privilege('authenticated', 'public.ordenes_reclamos', 'codigo_en_chat', 'SELECT') THEN
    RAISE EXCEPTION 'pagos: authenticated lee de mas';
  END IF;
END
$verify$;
