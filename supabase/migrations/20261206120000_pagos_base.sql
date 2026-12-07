-- Pago al recibir, base (T-01 de openspec/changes/2026-12-06-pago-al-recibir/tasks.md).
--
-- Crea las 11 tablas del pago con tarjeta que se cobra al entregar, la columna
-- sale_confirmations.modo_cobro, el indice unico de los avisos de pago en el
-- chat, la semilla de categorias (B7), la fila del latido del trabajador y la
-- llave HMAC de los codigos de entrega en Vault. No crea logica de negocio: la
-- maquina de estados y los RPC llegan en 20261206120100..20261206120600.
--
-- Permisos (design.md sec. 5): RLS activo en las 11; anon y authenticated sin
-- INSERT, UPDATE, DELETE ni TRUNCATE (todo se escribe por RPC SECURITY DEFINER);
-- authenticated lee solo las columnas que le tocan, con GRANT por columna, y
-- solo sus filas. Supabase da ALL por defecto a anon, authenticated y
-- service_role en cada tabla nueva: por eso cada tabla lleva REVOKE ALL antes de
-- sus GRANT. service_role solo lee: SELECT en las 11 (el panel /admin/pagos lee
-- con la clave de servicio); tampoco escribe directo, solo por RPC.
--
-- Sin BEGIN/COMMIT: scripts/apply-migration.mjs envuelve el archivo en una
-- transaccion junto con la fila de supabase_migrations.schema_migrations. En el
-- SQL Editor el script entero tambien corre como una sola transaccion.
--
-- Bloqueos: las FK toman SHARE ROW EXCLUSIVE sobre profiles y
-- sale_confirmations (sin escrituras) desde el inicio; ADD COLUMN con DEFAULT
-- constante no reescribe sale_confirmations pero la deja en ACCESS EXCLUSIVE, y
-- CREATE UNIQUE INDEX deja messages en SHARE. Todo hasta el COMMIT: por eso
-- esos dos van al final. lock_timeout corta si alguien retiene una tabla en vez
-- de formar una fila de espera. Aplicar en horario de poco trafico.
--
-- Reversion: docs/rollback/20261206120000_pagos_base_rollback.sql

SET LOCAL lock_timeout = '5s';

-- Supabase ya la trae en extensions; IF NOT EXISTS no hace nada en ese caso.
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------

-- Categorias de producto que admiten el pago (B7) y su clase de plazos.
-- Pedro las edita en el SQL Editor; una categoria nueva nace no permitida.
CREATE TABLE public.pagos_categorias (
  slug           text PRIMARY KEY CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  permitida      boolean NOT NULL DEFAULT false,
  clase_plazo    text NOT NULL DEFAULT 'general' CHECK (clase_plazo IN ('general', 'comida')),
  actualizada_at timestamptz NOT NULL DEFAULT now()
);

-- Cuenta de cobro del vendedor en el proveedor. La fila existe desde que el
-- admin lo habilita en el piloto, antes del alta: cuenta_externa_id es NULL
-- hasta entonces y unica cuando existe (B5). user_id queda en NULL si el perfil
-- se borra; la fila se conserva.
CREATE TABLE public.pagos_cuentas_vendedor (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              uuid UNIQUE REFERENCES public.profiles(id) ON DELETE SET NULL,
  proveedor            text NOT NULL DEFAULT 'stripe' CHECK (proveedor IN ('stripe', 'falso')),
  cuenta_externa_id    text CHECK (cuenta_externa_id IS NULL OR btrim(cuenta_externa_id) <> ''),
  estado               text NOT NULL DEFAULT 'pendiente'
                         CHECK (estado IN ('pendiente', 'activa', 'restringida', 'suspendida', 'desconectada')),
  puede_cobrar         boolean NOT NULL DEFAULT false,
  habilitado_piloto    boolean NOT NULL DEFAULT false,
  ventas_protegidas_ok integer NOT NULL DEFAULT 0 CHECK (ventas_protegidas_ok >= 0),
  vinculaciones        integer NOT NULL DEFAULT 0 CHECK (vinculaciones >= 0),
  suspendida_motivo    text,
  creada_at            timestamptz NOT NULL DEFAULT now(),
  actualizada_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pagos_cuentas_vendedor_cuenta_unica UNIQUE (proveedor, cuenta_externa_id)
);

-- La orden de pago de una venta. Montos en centavos enteros (MXN).
-- buyer_id, seller_id y chat_id son copias sin FK (design.md:142): sirven a la
-- RLS y dejan que la orden sobreviva a una baja, que las pone en NULL (T-06).
CREATE TABLE public.ordenes_pago (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_confirmation_id   uuid UNIQUE REFERENCES public.sale_confirmations(id) ON DELETE SET NULL,
  buyer_id               uuid,
  seller_id              uuid,
  chat_id                uuid,
  proveedor              text NOT NULL CHECK (proveedor IN ('stripe', 'falso')),
  cuenta_externa_id      text NOT NULL CHECK (btrim(cuenta_externa_id) <> ''),
  pago_externo_id        text CHECK (pago_externo_id IS NULL OR btrim(pago_externo_id) <> ''),
  estado                 text NOT NULL DEFAULT 'pendiente_pago' CHECK (estado IN (
                           'pendiente_pago', 'autorizada', 'captura_pendiente', 'captura_fallida',
                           'cobrada', 'en_disputa', 'cancelada', 'expirada', 'reembolsada')),
  clase_plazo            text NOT NULL CHECK (clase_plazo IN ('general', 'comida')),
  tipo_entrega           text NOT NULL DEFAULT 'pickup' CHECK (tipo_entrega = 'pickup'),
  monto_producto         integer NOT NULL CHECK (monto_producto > 0),
  monto_envio            integer NOT NULL DEFAULT 0 CHECK (monto_envio = 0),
  comision_vicino        integer NOT NULL DEFAULT 0 CHECK (comision_vicino = 0),
  monto_autorizado       integer NOT NULL,
  monto_capturado        integer NOT NULL DEFAULT 0,
  monto_reembolsado      integer NOT NULL DEFAULT 0,
  pagar_antes_de         timestamptz NOT NULL,
  autorizada_at          timestamptz,
  entregar_antes_de      timestamptz,
  vence_autorizacion_at  timestamptz,
  capture_before         timestamptz,
  cobrada_at             timestamptz,
  cerrada_at             timestamptz,
  reclamo_hasta          timestamptz,
  intentos_pago_fallidos integer NOT NULL DEFAULT 0 CHECK (intentos_pago_fallidos >= 0),
  terminos_version       text NOT NULL DEFAULT 'piloto-2026-12',
  creada_at              timestamptz NOT NULL DEFAULT now(),
  actualizada_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ordenes_pago_partes_distintas CHECK (buyer_id <> seller_id),
  CONSTRAINT ordenes_pago_monto_autorizado CHECK (monto_autorizado = monto_producto + monto_envio),
  CONSTRAINT ordenes_pago_monto_capturado CHECK (monto_capturado BETWEEN 0 AND monto_autorizado),
  CONSTRAINT ordenes_pago_monto_reembolsado CHECK (monto_reembolsado BETWEEN 0 AND monto_capturado),
  CONSTRAINT ordenes_pago_pago_unico UNIQUE (proveedor, pago_externo_id)
);
CREATE INDEX ordenes_pago_comprador_idx ON public.ordenes_pago (buyer_id, creada_at DESC);
CREATE INDEX ordenes_pago_vendedor_idx ON public.ordenes_pago (seller_id, creada_at DESC);

-- Codigo de entrega vigente de la orden: solo su HMAC, nunca el codigo. La
-- validacion correcta pone codigo_hmac en NULL; un codigo guardado siempre vence.
CREATE TABLE public.ordenes_codigo_entrega (
  orden_id          uuid PRIMARY KEY REFERENCES public.ordenes_pago(id),
  codigo_hmac       text CHECK (codigo_hmac IS NULL OR codigo_hmac ~ '^[0-9a-f]{64}$'),
  vence_at          timestamptz,
  intentos_fallidos integer NOT NULL DEFAULT 0 CHECK (intentos_fallidos >= 0),
  bloqueado_hasta   timestamptz,
  congelado         boolean NOT NULL DEFAULT false,
  revelaciones      integer NOT NULL DEFAULT 0 CHECK (revelaciones BETWEEN 0 AND 10),
  verificado_at     timestamptz,
  CONSTRAINT ordenes_codigo_entrega_vence CHECK (codigo_hmac IS NULL OR vence_at IS NOT NULL)
);

-- Bitacora de la orden, solo de insercion (disparador pagos_historial_inmutable).
-- actor_id sin FK: la baja del actor lo pone en NULL y es lo unico que cambia.
-- datos nunca lleva codigos, montos con nombre ni textos del usuario.
CREATE TABLE public.ordenes_historial (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  orden_id  uuid NOT NULL REFERENCES public.ordenes_pago(id),
  de        text CHECK (de IS NULL OR de IN (
              'pendiente_pago', 'autorizada', 'captura_pendiente', 'captura_fallida',
              'cobrada', 'en_disputa', 'cancelada', 'expirada', 'reembolsada')),
  a         text CHECK (a IS NULL OR a IN (
              'pendiente_pago', 'autorizada', 'captura_pendiente', 'captura_fallida',
              'cobrada', 'en_disputa', 'cancelada', 'expirada', 'reembolsada')),
  evento    text NOT NULL CHECK (char_length(evento) BETWEEN 1 AND 100),
  actor_id  uuid,
  datos     jsonb NOT NULL DEFAULT '{}'::jsonb,
  creado_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ordenes_historial_orden_idx ON public.ordenes_historial (orden_id, id);

-- Lo que VICINO pide al proveedor. id es la clave de idempotencia.
-- siguiente_intento_at admite NULL: el trabajador deja de reintentar.
CREATE TABLE public.pagos_operaciones (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  orden_id             uuid NOT NULL REFERENCES public.ordenes_pago(id),
  tipo                 text NOT NULL CHECK (tipo IN ('reservar', 'capturar', 'anular', 'reembolsar')),
  monto                integer NOT NULL CHECK (monto >= 0),
  estado               text NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'ok', 'fallo')),
  intentos             integer NOT NULL DEFAULT 0 CHECK (intentos >= 0),
  siguiente_intento_at timestamptz DEFAULT now(),
  ultimo_intento_at    timestamptz,
  respuesta            jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_id             uuid,
  creada_at            timestamptz NOT NULL DEFAULT now(),
  resuelta_at          timestamptz
);
-- Una operacion pendiente por tipo y orden; una captura y una reserva ok por orden (C5).
CREATE UNIQUE INDEX pagos_operaciones_una_pendiente
  ON public.pagos_operaciones (orden_id, tipo) WHERE estado = 'pendiente';
CREATE UNIQUE INDEX pagos_operaciones_una_captura
  ON public.pagos_operaciones (orden_id) WHERE tipo = 'capturar' AND estado = 'ok';
CREATE UNIQUE INDEX pagos_operaciones_una_reserva
  ON public.pagos_operaciones (orden_id) WHERE tipo = 'reservar' AND estado = 'ok';
CREATE INDEX pagos_operaciones_orden_idx ON public.pagos_operaciones (orden_id, creada_at);
CREATE INDEX pagos_operaciones_cola_idx
  ON public.pagos_operaciones (siguiente_intento_at) WHERE estado = 'pendiente';

-- Buzon de webhooks del proveedor. Al 20o fallo siguiente_intento_at queda NULL.
CREATE TABLE public.pagos_eventos (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proveedor            text NOT NULL CHECK (proveedor IN ('stripe', 'falso')),
  evento_externo_id    text NOT NULL CHECK (btrim(evento_externo_id) <> ''),
  tipo                 text NOT NULL,
  cuenta_externa_id    text NOT NULL,
  objeto_id            text NOT NULL,
  contracargo_id       text,
  livemode             boolean NOT NULL,
  recibido_at          timestamptz NOT NULL DEFAULT now(),
  procesado_at         timestamptz,
  intentos             integer NOT NULL DEFAULT 0 CHECK (intentos >= 0),
  siguiente_intento_at timestamptz DEFAULT now(),
  error                text,
  CONSTRAINT pagos_eventos_unico UNIQUE (proveedor, evento_externo_id)
);
CREATE INDEX pagos_eventos_cola_idx
  ON public.pagos_eventos (siguiente_intento_at) WHERE procesado_at IS NULL;

-- Reclamos del comprador. Las partes no ven codigo_en_chat, resuelto_por ni
-- nota_admin. descripcion y respuesta admiten NULL porque la baja borra los
-- textos del usuario (design.md, retencion c2).
CREATE TABLE public.ordenes_reclamos (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  orden_id        uuid NOT NULL REFERENCES public.ordenes_pago(id),
  motivo          text NOT NULL CHECK (motivo IN ('no_recibido', 'no_coincide', 'danado', 'otro')),
  descripcion     text CHECK (descripcion IS NULL OR char_length(descripcion) BETWEEN 10 AND 1000),
  evidencia       text[] NOT NULL DEFAULT '{}' CHECK (cardinality(evidencia) <= 3),
  codigo_en_chat  boolean NOT NULL DEFAULT false,
  respuesta       text CHECK (respuesta IS NULL OR char_length(respuesta) BETWEEN 10 AND 1000),
  respondido_at   timestamptz,
  responder_hasta timestamptz,
  estado          text NOT NULL DEFAULT 'abierto' CHECK (estado IN ('abierto', 'resuelto')),
  resultado       text,
  monto_reembolso integer CHECK (monto_reembolso IS NULL OR monto_reembolso > 0),
  resuelto_por    uuid,
  nota_admin      text,
  abierto_at      timestamptz NOT NULL DEFAULT now(),
  resuelto_at     timestamptz
);
CREATE UNIQUE INDEX ordenes_reclamos_uno_abierto
  ON public.ordenes_reclamos (orden_id) WHERE estado = 'abierto';
CREATE INDEX ordenes_reclamos_orden_idx ON public.ordenes_reclamos (orden_id);

-- Contracargos del proveedor (solo admin).
CREATE TABLE public.pagos_contracargos (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  orden_id               uuid NOT NULL REFERENCES public.ordenes_pago(id),
  proveedor              text NOT NULL CHECK (proveedor IN ('stripe', 'falso')),
  contracargo_externo_id text NOT NULL CHECK (btrim(contracargo_externo_id) <> ''),
  monto                  integer CHECK (monto IS NULL OR monto >= 0),
  motivo                 text,
  estado                 text NOT NULL DEFAULT 'abierto' CHECK (estado IN ('abierto', 'ganado', 'perdido')),
  fecha_limite           timestamptz,
  creado_at              timestamptz NOT NULL DEFAULT now(),
  actualizado_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pagos_contracargos_unico UNIQUE (proveedor, contracargo_externo_id)
);
CREATE INDEX pagos_contracargos_orden_idx ON public.pagos_contracargos (orden_id);

-- Alertas para /admin/pagos; detalle sin datos personales. Una sola abierta por
-- tipo, orden y cuenta: pagos_alertar (T-02) usa ON CONFLICT sobre este indice,
-- con las mismas expresiones.
CREATE TABLE public.pagos_alertas (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo         text NOT NULL CHECK (tipo IN (
                 'fuera_de_banda', 'captura_fallida', 'captura_atascada', 'operacion_atascada',
                 'anulacion_fallida', 'reembolso_fallido', 'autorizacion_vencida',
                 'autorizacion_por_vencer', 'vendedor_suspendido', 'contracargo', 'reclamo_abierto',
                 'evento_atascado', 'trabajador_sin_latido', 'inconsistencia')),
  orden_id     uuid REFERENCES public.ordenes_pago(id),
  cuenta_id    uuid REFERENCES public.pagos_cuentas_vendedor(id),
  detalle      jsonb NOT NULL DEFAULT '{}'::jsonb,
  creada_at    timestamptz NOT NULL DEFAULT now(),
  atendida_at  timestamptz,
  atendida_por uuid,
  nota         text
);
CREATE UNIQUE INDEX pagos_alertas_una_abierta ON public.pagos_alertas (
  tipo,
  coalesce(orden_id, '00000000-0000-0000-0000-000000000000'::uuid),
  coalesce(cuenta_id, '00000000-0000-0000-0000-000000000000'::uuid)
) WHERE atendida_at IS NULL;

-- Ultimo latido del trabajador de pagos: una sola fila.
CREATE TABLE public.pagos_latido (
  id        boolean PRIMARY KEY DEFAULT true CHECK (id),
  ultimo_at timestamptz NOT NULL DEFAULT now(),
  detalle   jsonb NOT NULL DEFAULT '{}'::jsonb
);

-- ---------------------------------------------------------------------------
-- RLS y permisos: fuera lo que Supabase da por defecto, luego solo lo justo.
-- ---------------------------------------------------------------------------

ALTER TABLE public.pagos_categorias       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pagos_cuentas_vendedor ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ordenes_pago           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ordenes_codigo_entrega ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ordenes_historial      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pagos_operaciones      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pagos_eventos          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ordenes_reclamos       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pagos_contracargos     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pagos_alertas          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pagos_latido           ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.pagos_categorias       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.pagos_cuentas_vendedor FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.ordenes_pago           FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.ordenes_codigo_entrega FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.ordenes_historial      FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.pagos_operaciones      FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.pagos_eventos          FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.ordenes_reclamos       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.pagos_contracargos     FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.pagos_alertas          FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.pagos_latido           FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.ordenes_historial_id_seq FROM PUBLIC, anon, authenticated;

-- service_role solo lee. Toda escritura va por RPC SECURITY DEFINER, que corre
-- como el dueno de las tablas, igual que las acciones de las FK (ON DELETE SET
-- NULL). REVOKE ALL y luego GRANT SELECT deja solo la lectura en cualquier
-- version (en PG 17+ tambien quita MAINTAIN) sin depender de los privilegios por
-- defecto del proyecto.
REVOKE ALL ON public.pagos_categorias, public.pagos_cuentas_vendedor, public.ordenes_pago,
              public.ordenes_codigo_entrega, public.ordenes_historial, public.pagos_operaciones,
              public.pagos_eventos, public.ordenes_reclamos, public.pagos_contracargos,
              public.pagos_alertas, public.pagos_latido
  FROM service_role;
GRANT SELECT ON public.pagos_categorias, public.pagos_cuentas_vendedor, public.ordenes_pago,
                public.ordenes_codigo_entrega, public.ordenes_historial, public.pagos_operaciones,
                public.pagos_eventos, public.ordenes_reclamos, public.pagos_contracargos,
                public.pagos_alertas, public.pagos_latido
  TO service_role;
REVOKE USAGE, UPDATE ON SEQUENCE public.ordenes_historial_id_seq FROM service_role;

-- El vendedor ve su propia fila, sin la cuenta externa ni los motivos internos.
GRANT SELECT (id, user_id, estado, puede_cobrar, habilitado_piloto, ventas_protegidas_ok,
              creada_at, actualizada_at)
  ON public.pagos_cuentas_vendedor TO authenticated;
CREATE POLICY pagos_cuentas_vendedor_propia ON public.pagos_cuentas_vendedor
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- Comprador y vendedor ven su orden, sin proveedor, cuenta_externa_id,
-- pago_externo_id ni capture_before.
GRANT SELECT (id, sale_confirmation_id, buyer_id, seller_id, chat_id, estado, clase_plazo,
              tipo_entrega, monto_producto, monto_envio, comision_vicino, monto_autorizado,
              monto_capturado, monto_reembolsado, pagar_antes_de, autorizada_at,
              entregar_antes_de, vence_autorizacion_at, cobrada_at, cerrada_at, reclamo_hasta,
              intentos_pago_fallidos, terminos_version, creada_at, actualizada_at)
  ON public.ordenes_pago TO authenticated;
CREATE POLICY ordenes_pago_partes ON public.ordenes_pago
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) IN (buyer_id, seller_id));

-- Las partes ven la bitacora de su orden, sin actor ni datos.
GRANT SELECT (id, orden_id, de, a, evento, creado_at)
  ON public.ordenes_historial TO authenticated;
CREATE POLICY ordenes_historial_partes ON public.ordenes_historial
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.ordenes_pago o
                  WHERE o.id = ordenes_historial.orden_id
                    AND (SELECT auth.uid()) IN (o.buyer_id, o.seller_id)));

-- Las partes ven los reclamos de su orden, sin codigo_en_chat, resuelto_por ni nota_admin.
GRANT SELECT (id, orden_id, motivo, descripcion, evidencia, respuesta, respondido_at,
              responder_hasta, estado, resultado, monto_reembolso, abierto_at, resuelto_at)
  ON public.ordenes_reclamos TO authenticated;
CREATE POLICY ordenes_reclamos_partes ON public.ordenes_reclamos
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.ordenes_pago o
                  WHERE o.id = ordenes_reclamos.orden_id
                    AND (SELECT auth.uid()) IN (o.buyer_id, o.seller_id)));

-- ordenes_codigo_entrega, pagos_operaciones, pagos_eventos, pagos_contracargos,
-- pagos_alertas, pagos_latido y pagos_categorias: sin GRANT ni politica para el
-- cliente. Solo las leen los RPC y la clave de servicio.

-- ---------------------------------------------------------------------------
-- Bitacora solo de insercion
-- ---------------------------------------------------------------------------

-- Rechaza UPDATE, DELETE y TRUNCATE. La unica escritura posterior permitida es
-- la de la baja (T-06): poner actor_id en NULL sin tocar nada mas de la fila.
CREATE FUNCTION public.pagos_historial_inmutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.actor_id IS NULL
       AND (to_jsonb(NEW) - 'actor_id') = (to_jsonb(OLD) - 'actor_id') THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'La bitacora de pagos es solo de insercion'
    USING ERRCODE = '42501', HINT = 'bitacora_inmutable';
END
$$;

CREATE TRIGGER pagos_historial_inmutable
  BEFORE UPDATE OR DELETE ON public.ordenes_historial
  FOR EACH ROW EXECUTE FUNCTION public.pagos_historial_inmutable();
CREATE TRIGGER pagos_historial_inmutable_truncate
  BEFORE TRUNCATE ON public.ordenes_historial
  FOR EACH STATEMENT EXECUTE FUNCTION public.pagos_historial_inmutable();

-- Interna: nadie la llama directo (los disparadores no piden EXECUTE al dispararse).
REVOKE ALL ON FUNCTION public.pagos_historial_inmutable() FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Semillas
-- ---------------------------------------------------------------------------

-- Los 30 slugs de producto de packages/shared/src/constants/categories.ts
-- (:16-34, :47, :53-62). Servicios, empleos y otros no entran: sin fila, sin pago.
INSERT INTO public.pagos_categorias (slug, permitida, clase_plazo) VALUES
  ('comida',                  true,  'comida'),
  ('postres',                 true,  'comida'),
  ('ropa',                    true,  'general'),
  ('joyeria',                 true,  'general'),
  ('tecnologia',              true,  'general'),
  ('hogar',                   true,  'general'),
  ('electrodomesticos',       true,  'general'),
  ('belleza',                 true,  'general'),
  ('salud',                   true,  'general'),
  ('deportes',                true,  'general'),
  ('mascotas',                true,  'general'),
  ('bebes',                   true,  'general'),
  ('vehiculos',               false, 'general'),
  ('libros',                  true,  'general'),
  ('juguetes',                true,  'general'),
  ('arte',                    true,  'general'),
  ('regalos',                 true,  'general'),
  ('muebles',                 true,  'general'),
  ('herramientas',            true,  'general'),
  ('proveedores-mayoreo',     true,  'general'),
  ('alimentos-mayoreo',       true,  'comida'),
  ('ropa-mayoreo',            true,  'general'),
  ('tecnologia-mayoreo',      true,  'general'),
  ('materiales-construccion', true,  'general'),
  ('limpieza-mayoreo',        true,  'general'),
  ('papeleria-mayoreo',       true,  'general'),
  ('cosmeticos-mayoreo',      true,  'general'),
  ('insumos-restaurantes',    true,  'general'),
  ('materias-primas',         true,  'general'),
  ('otros-mayoreo',           true,  'general');

INSERT INTO public.pagos_latido (id) VALUES (true);

-- Llave HMAC de los codigos de entrega: 32 bytes al azar, en Vault. Solo se crea
-- si falta: reaplicar la migracion despues de su reversa reutiliza la misma.
DO $llave$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'pagos_codigo_llave') THEN
    PERFORM vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'pagos_codigo_llave',
      'Llave HMAC de los codigos de entrega de Pago al recibir (20261206120000). '
        || 'Borrarla invalida los codigos vivos.');
  END IF;
END
$llave$;

-- ---------------------------------------------------------------------------
-- sale_confirmations.modo_cobro y avisos de pago en el chat
-- ---------------------------------------------------------------------------
-- Al final a proposito: ADD COLUMN deja sale_confirmations en ACCESS EXCLUSIVE
-- (ni lecturas) hasta el COMMIT, y el indice deja messages en SHARE (sin
-- escrituras). Venta antes que mensajes, el mismo orden que confirmar_venta.

-- 'protegido' solo lo pone el camino de pagos (crear_orden_protegida, T-03); el
-- disparador de T-02 lo hace inmutable. El cliente lo lee y nunca lo escribe:
-- GRANT por columna (ADD COLUMN no hereda los permisos de las columnas hermanas).
ALTER TABLE public.sale_confirmations
  ADD COLUMN modo_cobro text NOT NULL DEFAULT 'directo'
  CONSTRAINT sale_confirmations_modo_cobro_valido CHECK (modo_cobro IN ('directo', 'protegido'));
GRANT SELECT (modo_cobro) ON public.sale_confirmations TO authenticated;

-- Un aviso de cada tipo por venta (pagos_aviso_chat, T-02, inserta con ON CONFLICT DO NOTHING).
CREATE UNIQUE INDEX messages_unique_pago_aviso
  ON public.messages (sale_confirmation_id, message_type)
  WHERE message_type IN ('pago_apartado', 'pago_cobrado') AND sale_confirmation_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Verificacion: aborta la migracion si algun permiso o ajuste quedo de mas.
-- ---------------------------------------------------------------------------

DO $verify$
DECLARE
  tablas constant text[] := ARRAY[
    'pagos_categorias', 'pagos_cuentas_vendedor', 'ordenes_pago', 'ordenes_codigo_entrega',
    'ordenes_historial', 'pagos_operaciones', 'pagos_eventos', 'ordenes_reclamos',
    'pagos_contracargos', 'pagos_alertas', 'pagos_latido'];
  t         text;
  tabla     text;
  rol       text;
  col       text;
  visibles  text[];
  sobrantes text[];
  llave     text;
BEGIN
  FOREACH t IN ARRAY tablas LOOP
    tabla := format('public.%I', t);

    IF NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = tabla::regclass) THEN
      RAISE EXCEPTION 'pagos: % sin RLS', t;
    END IF;

    FOREACH rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_any_column_privilege(rol, tabla, 'INSERT')
         OR has_any_column_privilege(rol, tabla, 'UPDATE')
         OR has_any_column_privilege(rol, tabla, 'REFERENCES')
         OR has_table_privilege(rol, tabla, 'DELETE')
         OR has_table_privilege(rol, tabla, 'TRUNCATE')
         OR has_table_privilege(rol, tabla, 'TRIGGER') THEN
        RAISE EXCEPTION 'pagos: % tiene escritura en %', rol, t;
      END IF;
    END LOOP;

    IF has_any_column_privilege('anon', tabla, 'SELECT') THEN
      RAISE EXCEPTION 'pagos: anon lee %', t;
    END IF;

    -- El panel /admin/pagos lee con la clave de servicio: SELECT de tabla, completo.
    IF NOT has_table_privilege('service_role', tabla, 'SELECT') THEN
      RAISE EXCEPTION 'pagos: service_role no lee %', t;
    END IF;

    -- Exactamente estas columnas legibles para authenticated (las demas tablas: ninguna).
    visibles := CASE t
      WHEN 'pagos_cuentas_vendedor' THEN ARRAY[
        'id', 'user_id', 'estado', 'puede_cobrar', 'habilitado_piloto', 'ventas_protegidas_ok',
        'creada_at', 'actualizada_at']
      WHEN 'ordenes_pago' THEN ARRAY[
        'id', 'sale_confirmation_id', 'buyer_id', 'seller_id', 'chat_id', 'estado', 'clase_plazo',
        'tipo_entrega', 'monto_producto', 'monto_envio', 'comision_vicino', 'monto_autorizado',
        'monto_capturado', 'monto_reembolsado', 'pagar_antes_de', 'autorizada_at',
        'entregar_antes_de', 'vence_autorizacion_at', 'cobrada_at', 'cerrada_at', 'reclamo_hasta',
        'intentos_pago_fallidos', 'terminos_version', 'creada_at', 'actualizada_at']
      WHEN 'ordenes_historial' THEN ARRAY['id', 'orden_id', 'de', 'a', 'evento', 'creado_at']
      WHEN 'ordenes_reclamos' THEN ARRAY[
        'id', 'orden_id', 'motivo', 'descripcion', 'evidencia', 'respuesta', 'respondido_at',
        'responder_hasta', 'estado', 'resultado', 'monto_reembolso', 'abierto_at', 'resuelto_at']
      ELSE ARRAY[]::text[]
    END;

    SELECT array_agg(v) INTO sobrantes
      FROM unnest(visibles) AS v
     WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
                        WHERE a.attrelid = tabla::regclass AND a.attname = v
                          AND a.attnum > 0 AND NOT a.attisdropped);
    IF sobrantes IS NOT NULL THEN
      RAISE EXCEPTION 'pagos: columnas esperadas que no existen en %: %', t, sobrantes;
    END IF;

    FOR col IN
      SELECT a.attname FROM pg_catalog.pg_attribute a
       WHERE a.attrelid = tabla::regclass AND a.attnum > 0 AND NOT a.attisdropped
    LOOP
      IF has_column_privilege('authenticated', tabla, col, 'SELECT') <> (col = ANY (visibles)) THEN
        RAISE EXCEPTION 'pagos: SELECT de authenticated en %.% no es el esperado', t, col;
      END IF;
    END LOOP;
  END LOOP;

  FOREACH rol IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_sequence_privilege(rol, pg_get_serial_sequence('public.ordenes_historial', 'id'),
                              'USAGE, SELECT, UPDATE') THEN
      RAISE EXCEPTION 'pagos: % usa la secuencia de ordenes_historial', rol;
    END IF;
    IF has_column_privilege(rol, 'public.sale_confirmations', 'modo_cobro', 'INSERT')
       OR has_column_privilege(rol, 'public.sale_confirmations', 'modo_cobro', 'UPDATE') THEN
      RAISE EXCEPTION 'pagos: % escribe sale_confirmations.modo_cobro', rol;
    END IF;
  END LOOP;

  IF has_sequence_privilege('service_role', pg_get_serial_sequence('public.ordenes_historial', 'id'),
                            'USAGE, UPDATE') THEN
    RAISE EXCEPTION 'pagos: service_role usa la secuencia de ordenes_historial';
  END IF;

  IF NOT has_column_privilege('authenticated', 'public.sale_confirmations', 'modo_cobro', 'SELECT') THEN
    RAISE EXCEPTION 'pagos: authenticated no lee sale_confirmations.modo_cobro';
  END IF;

  FOREACH rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_function_privilege(rol, 'public.pagos_historial_inmutable()', 'EXECUTE') THEN
      RAISE EXCEPTION 'pagos: % puede ejecutar pagos_historial_inmutable', rol;
    END IF;
  END LOOP;

  IF (SELECT count(*) FROM pg_catalog.pg_trigger g
       WHERE g.tgrelid = 'public.ordenes_historial'::regclass
         AND g.tgname IN ('pagos_historial_inmutable', 'pagos_historial_inmutable_truncate')
         AND g.tgenabled IN ('O', 'A')) <> 2 THEN
    RAISE EXCEPTION 'pagos: la bitacora no tiene activos sus dos disparadores';
  END IF;

  -- Fuera de Realtime (si la publicacion no existe, no hay filas).
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_publication_tables p
              WHERE p.pubname = 'supabase_realtime' AND p.schemaname = 'public'
                AND p.tablename = ANY (tablas)) THEN
    RAISE EXCEPTION 'pagos: una tabla de pagos esta en supabase_realtime';
  END IF;

  SELECT s.decrypted_secret INTO llave
    FROM vault.decrypted_secrets s WHERE s.name = 'pagos_codigo_llave';
  IF llave IS NULL OR llave !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'pagos: falta la llave pagos_codigo_llave o no son 32 bytes en hex';
  END IF;
END
$verify$;

-- VERIFY (a mano, solo lectura, despues de aplicar):
--   SELECT grantee, table_name, column_name FROM information_schema.column_privileges
--    WHERE table_schema = 'public' AND privilege_type = 'SELECT'
--      AND (table_name IN ('ordenes_pago', 'ordenes_historial', 'ordenes_reclamos',
--                          'pagos_cuentas_vendedor')
--           OR (table_name = 'sale_confirmations' AND column_name = 'modo_cobro'))
--    ORDER BY 2, 1, 3;
--   SELECT table_name, privilege_type FROM information_schema.role_table_grants
--    WHERE table_schema = 'public' AND grantee = 'service_role'
--      AND table_name ~ '^(pagos|ordenes)_'
--    ORDER BY 1, 2;                                           -- 11 filas, solo SELECT
--   SELECT count(*) FROM public.pagos_categorias;            -- 30
--   SELECT name FROM vault.secrets WHERE name = 'pagos_codigo_llave';  -- 1 fila
