-- Ensayo STAGING de Pago al recibir: cuerpos exactos de las migraciones
-- 20261217090000 a 20261217090500, en orden, y validaciones que lanzan si algo
-- falla. Generado desde esas migraciones (T-07 de
-- openspec/changes/2026-12-06-pago-al-recibir/tasks.md). El cron (20261217090600) no
-- entra: crea jobs de pg_cron fuera de esta transaccion logica.
--
-- Una sola transaccion que termina en ROLLBACK: no deja nada. NO pegar un
-- COMMIT. Correr en el SQL Editor de STAGING como postgres, antes de aplicar
-- las migraciones (si ya estan aplicadas, el primer CREATE TABLE falla).
--
-- Antes de correr, reemplazar los tres marcadores de PARAMETROS por ids de
-- staging (nunca de produccion): un comprador, un vendedor y un producto
-- disponible del vendedor, tipo 'producto', de una categoria permitida del
-- piloto. Si un marcador queda sin reemplazar, el cast a uuid falla aqui.
-- Si staging no tiene datos, usar en su lugar el bloque de
-- scripts/staging/ensayo-datos-de-prueba.sql (crea los tres dentro de la
-- transaccion). Prechequeo del 17-dic-2026: staging tiene todo lo que estas
-- migraciones tocan y aun no tiene las tablas de pagos.
--
-- Validaciones (leccion 2 de CLAUDE.md: SET LOCAL ROLE, no solo claims):
--   1. privilegios por columna (information_schema.column_privileges) y de
--      tabla de las 11 tablas para anon, authenticated y service_role;
--   2. has_function_privilege de cada RPC y cada interna;
--   3. disparadores, y zz_pagos_codigo_en_chat el ultimo BEFORE INSERT de
--      messages con los disparadores reales de staging;
--   4. recorrido crear -> autorizar -> revelar -> validar -> cobrar, cada paso
--      con su rol real (authenticated o service_role) y sus claims.
BEGIN;

CREATE TEMP TABLE ensayo_parametros ON COMMIT DROP AS
SELECT '<uuid-comprador>'::uuid AS comprador,
       '<uuid-vendedor>'::uuid  AS vendedor,
       '<uuid-producto>'::uuid  AS producto;

-- ===========================================================================
-- supabase/migrations/20261217090000_pagos_base.sql (cuerpo exacto)
-- ===========================================================================
-- Pago al recibir, base (T-01 de openspec/changes/2026-12-06-pago-al-recibir/tasks.md).
--
-- Crea las 11 tablas del pago con tarjeta que se cobra al entregar, la columna
-- sale_confirmations.modo_cobro, el indice unico de los avisos de pago en el
-- chat, la semilla de categorias (B7), la fila del latido del trabajador y la
-- llave HMAC de los codigos de entrega en Vault. No crea logica de negocio: la
-- maquina de estados y los RPC llegan en 20261217090100..20261217090600.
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
-- Reversion: docs/rollback/20261217090000_pagos_base_rollback.sql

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
      'Llave HMAC de los codigos de entrega de Pago al recibir (20261217090000). '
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

-- ===========================================================================
-- supabase/migrations/20261217090100_pagos_estados.sql (cuerpo exacto)
-- ===========================================================================
-- Pago al recibir, maquina de estados (T-02 de openspec/changes/2026-12-06-pago-al-recibir/tasks.md).
--
-- Internas, sin EXECUTE para nadie mas que el dueno (las llaman los RPC de
-- 20261217090200..20261217090400):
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
-- Reversion: docs/rollback/20261217090100_pagos_estados_rollback.sql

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
-- expresiones del indice pagos_alertas_una_abierta (20261217090000).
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

-- ===========================================================================
-- supabase/migrations/20261217090200_pagos_rpc_cliente.sql (cuerpo exacto)
-- ===========================================================================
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

-- ===========================================================================
-- supabase/migrations/20261217090300_pagos_rpc_servicio.sql (cuerpo exacto)
-- ===========================================================================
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

-- ===========================================================================
-- supabase/migrations/20261217090400_pagos_rpc_admin.sql (cuerpo exacto)
-- ===========================================================================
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

-- ===========================================================================
-- supabase/migrations/20261217090500_pagos_cambios_venta_y_chat.sql (cuerpo exacto)
-- ===========================================================================
-- Pago al recibir: la venta, la baja y el chat (T-06 de
-- openspec/changes/2026-12-06-pago-al-recibir/tasks.md).
--
--   expire_stale_confirmations  el cuerpo de 20260320000007:96-108 con
--                               AND modo_cobro = 'directo': una venta
--                               protegida vence por su orden (vencer_ordenes),
--                               y pagos_guardia_venta_protegida la rechazaria.
--   delete_user_data            el cuerpo de 20261214120000 (seccion 7, la
--                               ultima definicion al escribir esto) con el
--                               chequeo de pagos entre las guardas y los
--                               CANDADOS. Mismos permisos: solo service_role.
--   pagos_bloquea_baja          orden viva o cerrada hace menos de 120 dias.
--   pagos_anonimizar_usuario    quita a la persona de ordenes, reclamos,
--                               bitacora y cuenta de cobro.
--   pagos_guardia_borrado_venta BEFORE DELETE en sale_confirmations: una
--                               venta con orden viva no se borra, ni por la
--                               cascada del producto (PT409 venta_con_orden_viva).
--   zz_pagos_codigo_en_chat     BEFORE INSERT en messages (user_text): tapa el
--                               codigo de entrega vigente de una orden entre
--                               las dos personas del chat, congela el codigo y
--                               lo anota en la bitacora. Va el ultimo de los
--                               BEFORE INSERT (zz_) y nunca rompe el chat: si
--                               falla, deja pasar el mensaje con un WARNING.
--
-- Orden de archivos: 20261214120000_comunidades_organizadores.sql reescribe
-- delete_user_data y ordena ANTES de este archivo, asi que aqui se parte de su
-- cuerpo y este gana. Quien cambie delete_user_data despues de esto tiene que
-- conservar las dos lineas de pagos.
--
-- Sin BEGIN/COMMIT: scripts/apply-migration.mjs envuelve el archivo.
-- Reversion: docs/rollback/20261217090500_pagos_cambios_venta_y_chat_rollback.sql

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- La venta
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION expire_stale_confirmations()
RETURNS INTEGER AS $$
DECLARE
  expired_count INTEGER;
BEGIN
  UPDATE sale_confirmations
  SET status = 'expired', updated_at = NOW()
  WHERE status = 'pending_confirmation'
    AND created_at < NOW() - INTERVAL '72 hours'
    AND modo_cobro = 'directo';
  GET DIAGNOSTICS expired_count = ROW_COUNT;
  RETURN expired_count;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION public.pagos_guardia_borrado_venta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF public.pagos_venta_con_orden_viva(OLD.id) THEN
    RAISE EXCEPTION 'pagos: la venta tiene una orden viva' USING ERRCODE = 'PT409', HINT = 'venta_con_orden_viva';
  END IF;
  RETURN OLD;
END
$$;

CREATE TRIGGER pagos_guardia_borrado_venta
  BEFORE DELETE ON public.sale_confirmations
  FOR EACH ROW EXECUTE FUNCTION public.pagos_guardia_borrado_venta();

-- ---------------------------------------------------------------------------
-- La baja
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.pagos_bloquea_baja(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.ordenes_pago o
     WHERE (o.buyer_id = p_user_id OR o.seller_id = p_user_id)
       AND (o.estado IN ('pendiente_pago', 'autorizada', 'captura_pendiente', 'captura_fallida', 'en_disputa')
            OR coalesce(o.cerrada_at, o.actualizada_at) > now() - interval '120 days'))
$$;

-- Devuelve cuantas ordenes tenian a la persona. La bitacora solo admite poner
-- actor_id en NULL (pagos_historial_inmutable). Tambien quita a la persona de
-- lo que dice quien hizo algo (operaciones, reclamos que resolvio, alertas que
-- atendio). Los archivos de evidencia del bucket privado no se tocan aqui.
CREATE FUNCTION public.pagos_anonimizar_usuario(p_user_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ordenes uuid[];
BEGIN
  IF p_user_id IS NULL THEN
    RETURN 0;
  END IF;
  SELECT coalesce(array_agg(o.id ORDER BY o.id), '{}') INTO v_ordenes
    FROM (SELECT o2.id FROM public.ordenes_pago o2
           WHERE o2.buyer_id = p_user_id OR o2.seller_id = p_user_id
           ORDER BY o2.id FOR UPDATE) o;

  UPDATE public.ordenes_pago o
     SET buyer_id  = CASE WHEN o.buyer_id = p_user_id THEN NULL ELSE o.buyer_id END,
         seller_id = CASE WHEN o.seller_id = p_user_id THEN NULL ELSE o.seller_id END,
         chat_id   = NULL,
         actualizada_at = now()
   WHERE o.id = ANY (v_ordenes);

  UPDATE public.ordenes_reclamos r
     SET descripcion = CASE WHEN r.descripcion IS NULL THEN NULL ELSE '[eliminado por baja]' END,
         respuesta   = CASE WHEN r.respuesta IS NULL THEN NULL ELSE '[eliminado por baja]' END,
         evidencia   = '{}'
   WHERE r.orden_id = ANY (v_ordenes);

  UPDATE public.ordenes_historial h SET actor_id = NULL WHERE h.actor_id = p_user_id;
  UPDATE public.pagos_operaciones op SET actor_id = NULL WHERE op.actor_id = p_user_id;
  UPDATE public.ordenes_reclamos r SET resuelto_por = NULL WHERE r.resuelto_por = p_user_id;
  UPDATE public.pagos_alertas a SET atendida_por = NULL WHERE a.atendida_por = p_user_id;
  UPDATE public.pagos_cuentas_vendedor cv SET user_id = NULL, actualizada_at = now() WHERE cv.user_id = p_user_id;

  RETURN cardinality(v_ordenes);
END
$$;

-- delete_user_data: el cuerpo de 20261214120000 sin cambiar una linea, con el
-- bloque PAGO AL RECIBIR entre las dos guardas y los CANDADOS.
CREATE OR REPLACE FUNCTION public.delete_user_data(target_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  deleted_summary JSONB := '{}'::JSONB;
  cnt INTEGER;
  v_comunidad  UUID;
  v_tocadas    INTEGER := 0;
  v_archivadas INTEGER := 0;
BEGIN
  IF auth.uid() IS NOT NULL AND auth.uid() != target_user_id THEN
    RAISE EXCEPTION 'Unauthorized: cannot delete another user''s data'
      USING ERRCODE = '42501';
  END IF;

  IF auth.uid() IS NULL
     AND coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'role', '') <> 'service_role'
     AND session_user <> 'postgres' THEN
    RAISE EXCEPTION 'Unauthorized: sin sesion propia esta funcion solo la puede llamar service_role'
      USING ERRCODE = '42501';
  END IF;

  -- PAGO AL RECIBIR (20261217090500). Con una orden viva o cerrada hace menos
  -- de 120 dias no hay baja (PT409 cuenta_con_ordenes, antes de tomar ni
  -- escribir nada); si no, las ordenes, sus reclamos y la bitacora quedan sin
  -- la persona antes de los borrados de abajo.
  IF public.pagos_bloquea_baja(target_user_id) THEN
    RAISE EXCEPTION 'cuenta_con_ordenes' USING ERRCODE = 'PT409', HINT = 'cuenta_con_ordenes';
  END IF;
  PERFORM public.pagos_anonimizar_usuario(target_user_id);

  -- ---------------------------------------------------------------------
  -- CANDADOS (20261214120000, seccion 7). Antes de escribir nada, lo que el
  -- borrado va a tocar, en el orden de la cabecera de esa migracion.
  -- ---------------------------------------------------------------------
  -- 1. La llave de membresia de la persona: salir, sacarla, asistir,
  --    canjear y crear un enlace la toman primero, y hacen fila con esto.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:membresia:' || target_user_id::text, 0));

  -- 2. Sus enlaces, por id, y creada_por a NULL. El ON DELETE SET NULL del
  --    perfil lo haria al final, con communities ya tomada; se hace aqui y
  --    se cuenta, como resolved_by.
  PERFORM 1
     FROM public.community_invites i
    WHERE i.creada_por = target_user_id
    ORDER BY i.id
      FOR UPDATE;
  UPDATE public.community_invites SET creada_por = NULL
   WHERE creada_por = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_invites_anonymized', cnt);

  -- 3. La llave de mando de cada comunidad de la que es duena, por id. El
  --    traspaso de abajo la vuelve a pedir, y es reentrante.
  FOR v_comunidad IN
    SELECT m.community_id
      FROM public.community_members m
     WHERE m.user_id = target_user_id
       AND m.left_at IS NULL
       AND m.role    = 'owner'
     ORDER BY m.community_id
  LOOP
    PERFORM pg_advisory_xact_lock(
      hashtextextended('comunidad:mando:' || v_comunidad::text, 0));
  END LOOP;

  -- 4. Las publicaciones que el borrado escribe: las suyas, las madres de
  --    sus comentarios (comentarios_count) y las que le gustaron
  --    (likes_count). Y los hilos de los eventos del paso 5, sean de quien
  --    sean: si creo un evento y va a el, la cascada escribe esa fila dos
  --    veces y la segunda vuelve a correr la FK del hilo (FOR KEY SHARE);
  --    con el hilo ya tomado, no espera.
  PERFORM 1
     FROM public.community_posts p
    WHERE p.id IN (SELECT p2.id FROM public.community_posts p2
                    WHERE p2.author_id = target_user_id
                   UNION
                   SELECT p2.parent_post_id FROM public.community_posts p2
                    WHERE p2.author_id = target_user_id
                   UNION
                   SELECT l.post_id FROM public.community_post_likes l
                    WHERE l.user_id = target_user_id
                   UNION
                   SELECT e.post_id FROM public.community_events e
                    WHERE e.creado_por = target_user_id
                       OR e.id IN (SELECT r.event_id FROM public.community_event_rsvps r
                                    WHERE r.user_id = target_user_id))
    ORDER BY p.id
      FOR UPDATE;

  -- 5. Los eventos que el borrado escribe: los que creo (creado_por), a los
  --    que va (asistentes_count) y los de los hilos que escribio (post_id).
  PERFORM 1
     FROM public.community_events e
    WHERE e.creado_por = target_user_id
       OR e.id IN (SELECT r.event_id FROM public.community_event_rsvps r
                    WHERE r.user_id = target_user_id)
       OR e.post_id IN (SELECT p2.id FROM public.community_posts p2
                         WHERE p2.author_id = target_user_id)
    ORDER BY e.id
      FOR UPDATE;

  -- Messages authored by user
  DELETE FROM public.messages WHERE autor_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('messages', cnt);

  -- Chats where user is buyer or seller
  DELETE FROM public.chats
    WHERE comprador_id = target_user_id OR vendedor_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('chats', cnt);

  -- Favorites
  DELETE FROM public.favorites WHERE usuario_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('favorites', cnt);

  -- Reviews authored by user
  DELETE FROM public.reviews WHERE reviewer_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('reviews_authored', cnt);

  DELETE FROM public.reviews
    WHERE product_id IN (
      SELECT id FROM public.products_services WHERE creador_id = target_user_id
    );
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('reviews_on_user_products', cnt);

  UPDATE public.reviews
    SET reviewed_id = NULL,
        anonymized_at = NOW()
    WHERE reviewed_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('reviews_received_anonymized', cnt);

  -- Sale confirmations (English column names in this table)
  DELETE FROM public.sale_confirmations
    WHERE buyer_id = target_user_id OR seller_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('sale_confirmations', cnt);

  -- Coupons
  DELETE FROM public.coupons WHERE vendedor_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('coupons', cnt);

  -- Disputes
  DELETE FROM public.disputes
    WHERE reporter_id = target_user_id OR reported_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('disputes', cnt);

  -- Notifications
  DELETE FROM public.notifications WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('notifications', cnt);

  -- Verifications (seller + trust)
  DELETE FROM public.seller_verification WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('seller_verifications', cnt);

  DELETE FROM public.trust_level_verification WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('trust_verifications', cnt);

  -- Bookings
  DELETE FROM public.bookings
    WHERE comprador_id = target_user_id OR vendedor_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('bookings', cnt);

  -- Service availability (via user's listings)
  DELETE FROM public.service_availability
    WHERE servicio_id IN (
      SELECT id FROM public.products_services WHERE creador_id = target_user_id
    );
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('service_availability', cnt);

  -- Product variants (via user's products)
  DELETE FROM public.product_variants
    WHERE producto_id IN (
      SELECT id FROM public.products_services WHERE creador_id = target_user_id
    );
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('product_variants', cnt);

  -- Media assets for user's products/services
  DELETE FROM public.media_assets
    WHERE owner_type IN ('producto', 'servicio')
      AND owner_id IN (
        SELECT id FROM public.products_services WHERE creador_id = target_user_id
      );
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('media_assets_products', cnt);

  -- Media assets for user's profile
  DELETE FROM public.media_assets
    WHERE owner_type = 'profile' AND owner_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('media_assets_profile', cnt);

  -- Products and services
  DELETE FROM public.products_services WHERE creador_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('products_services', cnt);

  -- Roles
  DELETE FROM public.user_roles WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('user_roles', cnt);

  -- ---------------------------------------------------------------------
  -- COMUNIDADES (bloque de 20260912220000, con las dos sentencias de
  -- solicitudes anadidas en 20260912230000). Primero el MANDO, luego el
  -- CONTENIDO.
  -- ---------------------------------------------------------------------
  FOR v_comunidad IN
    SELECT m.community_id
      FROM public.community_members m
     WHERE m.user_id = target_user_id
       AND m.left_at IS NULL
       AND m.role    = 'owner'
     ORDER BY m.community_id
  LOOP
    PERFORM public.comunidad_traspasa_mando(v_comunidad, target_user_id);
    v_tocadas := v_tocadas + 1;
    IF EXISTS (SELECT 1 FROM public.communities c
                WHERE c.id = v_comunidad AND c.owner_id IS NULL) THEN
      v_archivadas := v_archivadas + 1;
    END IF;
  END LOOP;
  deleted_summary := deleted_summary
    || jsonb_build_object('communities_traspasadas', v_tocadas)
    || jsonb_build_object('communities_archivadas',  v_archivadas);

  DELETE FROM public.community_post_likes WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_post_likes', cnt);

  DELETE FROM public.community_posts WHERE author_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_posts', cnt);

  -- NUEVO (20260912230000): las solicitudes propias se borran (la FK ya lo
  -- haria en cascada; se enumera para que el log de cumplimiento lo cuente) y
  -- las que esta persona RESOLVIO pierden el resolved_by (ON DELETE SET NULL
  -- tambien lo haria; se hace explicito y se cuenta, como reviews_received).
  DELETE FROM public.community_join_requests WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_join_requests', cnt);

  UPDATE public.community_join_requests SET resolved_by = NULL
   WHERE resolved_by = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_join_requests_resolved_anonymized', cnt);

  DELETE FROM public.community_members WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_memberships', cnt);

  DELETE FROM public.community_post_quota WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_post_quota', cnt);

  -- Profile (last, before auth.users)
  DELETE FROM public.profiles WHERE id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('profile', cnt);

  -- Audit log
  INSERT INTO public.account_deletion_log (
    deleted_user_id,
    deleted_at,
    summary
  ) VALUES (
    target_user_id,
    NOW(),
    deleted_summary
  );

  RETURN jsonb_build_object(
    'success', true,
    'user_id', target_user_id,
    'deleted_at', NOW(),
    'summary', deleted_summary
  );
END;
$function$;

COMMENT ON FUNCTION public.delete_user_data(uuid) IS
  'Borrado de cuenta. Enumera y cuenta a mano cada tabla porque deleted_summary se archiva en account_deletion_log como evidencia. Desde 20261217090500 (Pago al recibir), justo despues de las guardas: con una orden de pago viva o cerrada hace menos de 120 dias rechaza con PT409 cuenta_con_ordenes (pagos_bloquea_baja), y si no, quita a la persona de ordenes, reclamos, bitacora y cuenta de cobro (pagos_anonimizar_usuario). Desde 20261214120000, antes de escribir nada, toma la llave comunidad:membresia de la persona, bloquea sus enlaces y les pone creada_por a NULL (community_invites_anonymized), toma la llave de mando de cada comunidad de la que es duena y bloquea con FOR UPDATE, por id, las publicaciones y los eventos que va a escribir: el orden de la cabecera de esa migracion, para no cruzarse (40P01) con salir, sacar, asistir, canjear ni con moderar el hilo de un evento. Incluye el traspaso determinista del mando (comunidad_traspasa_mando), las solicitudes de union propias y la anonimizacion de resolved_by. Solo service_role (o SQL directo como postgres).';

REVOKE ALL ON FUNCTION public.delete_user_data(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_user_data(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- El chat
-- ---------------------------------------------------------------------------
-- Toma los digitos del texto (los de ancho completo pasan a ASCII), los
-- primeros 200, y compara cada ventana de 6 con el HMAC del codigo vigente de
-- cada orden autorizada entre las dos personas del chat, leyendo la llave una
-- vez. Si coincide, reemplaza el texto (no rechaza: con RAISE la anotacion se
-- perderia), congela el codigo y anota codigo_en_chat. Lo escribe antes de
-- tocar NEW, asi un error a medias deja pasar el mensaje tal cual.
CREATE FUNCTION public.pagos_filtro_codigo_chat()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_comprador uuid;
  v_vendedor  uuid;
  v_ordenes   uuid[];
  v_digitos   text;
  v_llave     text;
  v_orden     uuid;
  v_hmac      text;
  v_hallada   uuid;
  i           integer;
BEGIN
  BEGIN
    IF NEW.message_type IS DISTINCT FROM 'user_text' OR NEW.texto IS NULL THEN
      RETURN NEW;
    END IF;
    SELECT c.comprador_id, c.vendedor_id INTO v_comprador, v_vendedor
      FROM public.chats c WHERE c.id = NEW.chat_id;
    IF v_comprador IS NULL OR v_vendedor IS NULL THEN
      RETURN NEW;
    END IF;
    SELECT array_agg(o.id ORDER BY o.id) INTO v_ordenes
      FROM public.ordenes_pago o
      JOIN public.ordenes_codigo_entrega ce ON ce.orden_id = o.id
     WHERE o.estado = 'autorizada'
       AND ce.codigo_hmac IS NOT NULL AND ce.vence_at > now()
       AND ((o.buyer_id = v_comprador AND o.seller_id = v_vendedor)
         OR (o.buyer_id = v_vendedor AND o.seller_id = v_comprador));
    IF v_ordenes IS NULL THEN
      RETURN NEW;
    END IF;

    v_digitos := left(regexp_replace(
      translate(NEW.texto,
        chr(65296) || chr(65297) || chr(65298) || chr(65299) || chr(65300)
          || chr(65301) || chr(65302) || chr(65303) || chr(65304) || chr(65305),
        '0123456789'),
      '[^0-9]', '', 'g'), 200);
    IF char_length(v_digitos) < 6 THEN
      RETURN NEW;
    END IF;

    SELECT s.decrypted_secret INTO v_llave
      FROM vault.decrypted_secrets s WHERE s.name = 'pagos_codigo_llave';

    <<ventanas>>
    FOREACH v_orden IN ARRAY v_ordenes LOOP
      SELECT ce.codigo_hmac INTO v_hmac FROM public.ordenes_codigo_entrega ce WHERE ce.orden_id = v_orden;
      FOR i IN 1 .. char_length(v_digitos) - 5 LOOP
        IF public.pagos_hmac_codigo(v_orden, substr(v_digitos, i, 6), v_llave) = v_hmac THEN
          v_hallada := v_orden;
          EXIT ventanas;
        END IF;
      END LOOP;
    END LOOP;
    IF v_hallada IS NULL THEN
      RETURN NEW;
    END IF;

    -- Mismo orden de candados que validar_codigo_entrega y revelar_codigo_entrega
    -- (primero el chat, luego el codigo), para no trabarse con ellas.
    PERFORM 1 FROM public.chats c WHERE c.id = NEW.chat_id FOR UPDATE;
    UPDATE public.ordenes_codigo_entrega SET congelado = true WHERE orden_id = v_hallada;
    INSERT INTO public.ordenes_historial (orden_id, de, a, evento, actor_id, datos)
    VALUES (v_hallada, NULL, NULL, 'codigo_en_chat', NEW.autor_id, jsonb_build_object('mensaje', NEW.id));
    NEW.texto := 'C' || chr(243) || 'digo oculto: nunca compartas tu c' || chr(243)
      || 'digo de Pago al recibir.';
    RETURN NEW;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'pagos_filtro_codigo_chat %', SQLSTATE;
    RETURN NEW;
  END;
END
$$;

CREATE TRIGGER zz_pagos_codigo_en_chat
  BEFORE INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.pagos_filtro_codigo_chat();

-- ---------------------------------------------------------------------------
-- Privilegios
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.pagos_bloquea_baja(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_anonimizar_usuario(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_guardia_borrado_venta() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_filtro_codigo_chat() FROM PUBLIC, anon, authenticated, service_role;

DO $verify$
DECLARE
  f   text;
  rol text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.pagos_bloquea_baja(uuid)', 'public.pagos_anonimizar_usuario(uuid)',
    'public.pagos_guardia_borrado_venta()', 'public.pagos_filtro_codigo_chat()']
  LOOP
    FOREACH rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(rol, f, 'EXECUTE') THEN
        RAISE EXCEPTION 'pagos: % puede ejecutar %', rol, f;
      END IF;
    END LOOP;
    IF (SELECT NOT p.prosecdef OR p.proconfig IS NULL OR NOT ('search_path=""' = ANY (p.proconfig))
          FROM pg_catalog.pg_proc p WHERE p.oid = f::regprocedure) THEN
      RAISE EXCEPTION 'pagos: % sin SECURITY DEFINER o sin search_path vacio', f;
    END IF;
  END LOOP;

  IF NOT has_function_privilege('service_role', 'public.delete_user_data(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'pagos: service_role no puede ejecutar delete_user_data';
  END IF;
  FOREACH rol IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(rol, 'public.delete_user_data(uuid)', 'EXECUTE') THEN
      RAISE EXCEPTION 'pagos: % puede ejecutar delete_user_data', rol;
    END IF;
  END LOOP;
  IF position('pagos_bloquea_baja' IN pg_get_functiondef('public.delete_user_data(uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'pagos: delete_user_data sin el chequeo de pagos';
  END IF;
  IF position('modo_cobro' IN pg_get_functiondef('public.expire_stale_confirmations()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'pagos: expire_stale_confirmations sin el filtro de modo_cobro';
  END IF;

  -- El filtro corre el ultimo de los BEFORE INSERT de messages (orden por nombre).
  IF (SELECT t.tgname FROM pg_catalog.pg_trigger t
       WHERE t.tgrelid = 'public.messages'::regclass AND NOT t.tgisinternal
         AND (t.tgtype & 2) = 2 AND (t.tgtype & 4) = 4
       ORDER BY t.tgname DESC LIMIT 1) <> 'zz_pagos_codigo_en_chat' THEN
    RAISE EXCEPTION 'pagos: zz_pagos_codigo_en_chat no es el ultimo BEFORE INSERT de messages';
  END IF;
END
$verify$;

-- ===========================================================================
-- VALIDACIONES (como postgres)
-- ===========================================================================

-- 1. Privilegios de tabla y por columna.
DO $privilegios$
DECLARE
  t       text;
  rol     text;
  n       integer;
  tablas  text[] := ARRAY['pagos_categorias', 'pagos_cuentas_vendedor', 'ordenes_pago',
    'ordenes_codigo_entrega', 'ordenes_historial', 'pagos_operaciones', 'pagos_eventos',
    'ordenes_reclamos', 'pagos_contracargos', 'pagos_alertas', 'pagos_latido'];
  ocultas text[][] := ARRAY[
    ['ordenes_pago', 'proveedor'], ['ordenes_pago', 'cuenta_externa_id'],
    ['ordenes_pago', 'pago_externo_id'], ['ordenes_pago', 'capture_before'],
    ['pagos_cuentas_vendedor', 'cuenta_externa_id'], ['pagos_cuentas_vendedor', 'proveedor'],
    ['pagos_cuentas_vendedor', 'suspendida_motivo'], ['pagos_cuentas_vendedor', 'vinculaciones'],
    ['ordenes_historial', 'actor_id'], ['ordenes_historial', 'datos'],
    ['ordenes_reclamos', 'codigo_en_chat'], ['ordenes_reclamos', 'resuelto_por'],
    ['ordenes_reclamos', 'nota_admin']];
BEGIN
  FOREACH t IN ARRAY tablas LOOP
    IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = ('public.' || t)::regclass) THEN
      RAISE EXCEPTION 'ENSAYO: % sin RLS', t;
    END IF;
    FOREACH rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      SELECT count(*) INTO n FROM information_schema.table_privileges p
       WHERE p.table_schema = 'public' AND p.table_name = t AND p.grantee = rol
         AND p.privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE');
      IF n > 0 THEN RAISE EXCEPTION 'ENSAYO: % escribe en %', rol, t; END IF;
      SELECT count(*) INTO n FROM information_schema.column_privileges p
       WHERE p.table_schema = 'public' AND p.table_name = t AND p.grantee = rol
         AND p.privilege_type IN ('INSERT', 'UPDATE');
      IF n > 0 THEN RAISE EXCEPTION 'ENSAYO: % escribe columnas de %', rol, t; END IF;
    END LOOP;
    SELECT count(*) INTO n FROM information_schema.column_privileges p
     WHERE p.table_schema = 'public' AND p.table_name = t AND p.grantee = 'anon';
    IF n > 0 THEN RAISE EXCEPTION 'ENSAYO: anon lee %', t; END IF;
    IF NOT has_table_privilege('service_role', 'public.' || t, 'SELECT') THEN
      RAISE EXCEPTION 'ENSAYO: service_role no lee %', t;
    END IF;
  END LOOP;

  FOR i IN 1 .. array_length(ocultas, 1) LOOP
    IF has_column_privilege('authenticated', 'public.' || ocultas[i][1], ocultas[i][2], 'SELECT') THEN
      RAISE EXCEPTION 'ENSAYO: authenticated lee %.%', ocultas[i][1], ocultas[i][2];
    END IF;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['pagos_categorias', 'ordenes_codigo_entrega', 'pagos_operaciones',
                           'pagos_eventos', 'pagos_contracargos', 'pagos_alertas', 'pagos_latido'] LOOP
    SELECT count(*) INTO n FROM information_schema.column_privileges p
     WHERE p.table_schema = 'public' AND p.table_name = t AND p.grantee = 'authenticated';
    IF n > 0 THEN RAISE EXCEPTION 'ENSAYO: authenticated lee columnas de %', t; END IF;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['ordenes_pago.estado', 'ordenes_pago.monto_autorizado',
                           'ordenes_historial.evento', 'ordenes_reclamos.motivo',
                           'pagos_cuentas_vendedor.habilitado_piloto', 'sale_confirmations.modo_cobro'] LOOP
    IF NOT has_column_privilege('authenticated', 'public.' || split_part(t, '.', 1), split_part(t, '.', 2), 'SELECT') THEN
      RAISE EXCEPTION 'ENSAYO: authenticated no lee %', t;
    END IF;
  END LOOP;
END
$privilegios$;

-- 2. Quien ejecuta cada funcion.
DO $funciones$
DECLARE
  f       text;
  rol     text;
  cliente text[] := ARRAY['pagos_puede_ofrecer(uuid)', 'crear_orden_protegida(uuid)',
    'revelar_codigo_entrega(uuid)', 'validar_codigo_entrega(uuid,text)', 'cancelar_orden(uuid,text)',
    'abrir_reclamo_orden(uuid,text,text,text[])', 'responder_reclamo_orden(uuid,text)'];
  servicio text[] := ARRAY['pagos_datos_cuenta(uuid)', 'pagos_registrar_cuenta(uuid,text,text)',
    'pagos_actualizar_cuenta(text,text,text,boolean)', 'pagos_iniciar_reserva(uuid,uuid)',
    'pagos_registrar_reserva(uuid,text)', 'pagos_datos_orden(uuid,uuid)', 'pagos_datos_operacion(uuid)',
    'registrar_resultado_operacion(uuid,text,jsonb,text)',
    'pagos_registrar_evento(text,text,text,text,text,text,boolean)', 'aplicar_evento_pago(jsonb)',
    'pagos_marcar_evento(uuid,boolean,text)', 'pagos_tomar_eventos(integer)',
    'pagos_tomar_operaciones(integer)', 'vencer_ordenes()', 'pagos_registrar_latido(jsonb)',
    'pagos_purgar_eventos()',
    'pagos_habilitar_vendedor_piloto(uuid,uuid,boolean,text)', 'pagos_desvincular_cuenta(uuid,uuid,text)',
    'resolver_reclamo_orden(uuid,uuid,text,text,integer)',
    'pagos_resolver_captura_fallida(uuid,uuid,text,text)', 'pagos_atender_alerta(uuid,uuid,text)'];
  internas text[] := ARRAY['pagos_transicion_valida(text,text)', 'pagos_alertar(text,uuid,uuid,jsonb)',
    'pagos_aviso_chat(uuid,text)', 'pagos_hmac_codigo(uuid,text,text)', 'pagos_venta_con_orden_viva(uuid)',
    'pagos_cambiar_estado(uuid,text,text,text,uuid,jsonb)', 'pagos_bloquear_orden(uuid)',
    'pagos_motivo_no_elegible(uuid)', 'pagos_crear_operacion(uuid,text,integer,uuid,interval)',
    'pagos_hint_seguro(text)', 'pagos_pago_valido(jsonb)', 'pagos_autorizar(uuid,timestamptz,text)',
    'pagos_fuera_de_banda(uuid,text)', 'pagos_reconciliar_pago(uuid,jsonb,text,uuid)',
    'pagos_exigir_admin(uuid,text)', 'pagos_bloquea_baja(uuid)', 'pagos_anonimizar_usuario(uuid)'];
BEGIN
  FOREACH f IN ARRAY cliente LOOP
    IF NOT has_function_privilege('authenticated', 'public.' || f, 'EXECUTE')
       OR has_function_privilege('anon', 'public.' || f, 'EXECUTE')
       OR has_function_privilege('service_role', 'public.' || f, 'EXECUTE') THEN
      RAISE EXCEPTION 'ENSAYO: % debe ser solo de authenticated', f;
    END IF;
  END LOOP;
  FOREACH f IN ARRAY servicio LOOP
    IF NOT has_function_privilege('service_role', 'public.' || f, 'EXECUTE')
       OR has_function_privilege('anon', 'public.' || f, 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.' || f, 'EXECUTE') THEN
      RAISE EXCEPTION 'ENSAYO: % debe ser solo de service_role', f;
    END IF;
  END LOOP;
  FOREACH f IN ARRAY internas LOOP
    FOREACH rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(rol, 'public.' || f, 'EXECUTE') THEN
        RAISE EXCEPTION 'ENSAYO: % ejecuta la interna %', rol, f;
      END IF;
    END LOOP;
  END LOOP;
  IF has_function_privilege('authenticated', 'public.delete_user_data(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.delete_user_data(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'ENSAYO: permisos de delete_user_data cambiaron';
  END IF;
END
$funciones$;

-- 3. Disparadores.
DO $disparadores$
DECLARE
  ultimo text;
BEGIN
  IF (SELECT count(*) FROM pg_trigger t WHERE NOT t.tgisinternal AND (t.tgrelid, t.tgname) IN (
        ('public.sale_confirmations'::regclass, 'pagos_guardia_venta_protegida'),
        ('public.sale_confirmations'::regclass, 'pagos_guardia_borrado_venta'),
        ('public.messages'::regclass, 'zz_pagos_codigo_en_chat'),
        ('public.ordenes_historial'::regclass, 'pagos_historial_inmutable'))) <> 4 THEN
    RAISE EXCEPTION 'ENSAYO: falta un disparador de pagos';
  END IF;
  SELECT t.tgname INTO ultimo FROM pg_trigger t
   WHERE t.tgrelid = 'public.messages'::regclass AND NOT t.tgisinternal
     AND (t.tgtype & 2) = 2 AND (t.tgtype & 4) = 4
   ORDER BY t.tgname DESC LIMIT 1;
  IF ultimo <> 'zz_pagos_codigo_en_chat' THEN
    RAISE EXCEPTION 'ENSAYO: el ultimo BEFORE INSERT de messages es %', ultimo;
  END IF;
  IF position('pagos_bloquea_baja' IN pg_get_functiondef('public.delete_user_data(uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'ENSAYO: delete_user_data sin el chequeo de pagos';
  END IF;
END
$disparadores$;

-- 4. Recorrido. Preparacion como postgres: cuenta del piloto (proveedor
-- 'falso') y una venta pendiente iniciada por el vendedor.
CREATE TEMP TABLE ensayo_valores (clave text PRIMARY KEY, valor text NOT NULL) ON COMMIT DROP;
GRANT SELECT, INSERT ON ensayo_valores TO authenticated, service_role;
GRANT SELECT ON ensayo_parametros TO authenticated, service_role;

DO $preparar$
DECLARE
  p      ensayo_parametros%ROWTYPE;
  v_sale uuid;
BEGIN
  SELECT * INTO p FROM ensayo_parametros;
  IF NOT EXISTS (SELECT 1 FROM public.products_services ps
                  WHERE ps.id = p.producto AND ps.creador_id = p.vendedor) THEN
    RAISE EXCEPTION 'ENSAYO: el producto no es del vendedor';
  END IF;
  INSERT INTO public.pagos_cuentas_vendedor
    (user_id, proveedor, cuenta_externa_id, estado, puede_cobrar, habilitado_piloto, ventas_protegidas_ok)
  VALUES (p.vendedor, 'falso', 'acct_ensayo_' || replace(gen_random_uuid()::text, '-', ''), 'activa', true, true, 5)
  ON CONFLICT (user_id) DO UPDATE
    SET proveedor = EXCLUDED.proveedor, cuenta_externa_id = EXCLUDED.cuenta_externa_id, estado = 'activa',
        puede_cobrar = true, habilitado_piloto = true, ventas_protegidas_ok = 5;
  INSERT INTO public.sale_confirmations
    (product_id, buyer_id, seller_id, chat_id, initiated_by, precio_acordado, tipo_entrega)
  VALUES (p.producto, p.comprador, p.vendedor, NULL, p.vendedor, 150, 'pickup')
  RETURNING id INTO v_sale;
  INSERT INTO ensayo_valores VALUES ('venta', v_sale::text);
END
$preparar$;

-- 4a. El comprador crea la orden.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', (SELECT comprador::text FROM ensayo_parametros), true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', (SELECT comprador FROM ensayo_parametros), 'role', 'authenticated')::text, true);
DO $crear$
DECLARE
  r jsonb;
BEGIN
  IF NOT public.pagos_puede_ofrecer((SELECT valor::uuid FROM ensayo_valores WHERE clave = 'venta')) THEN
    RAISE EXCEPTION 'ENSAYO: pagos_puede_ofrecer dice que no (revisar producto, categoria y cuenta)';
  END IF;
  r := public.crear_orden_protegida((SELECT valor::uuid FROM ensayo_valores WHERE clave = 'venta'));
  IF r->>'estado' <> 'pendiente_pago' OR (r->>'repetida')::boolean THEN
    RAISE EXCEPTION 'ENSAYO: crear devolvio %', r;
  END IF;
  INSERT INTO ensayo_valores VALUES ('orden', r->>'orden_id');
  IF (SELECT count(*) FROM public.ordenes_pago o WHERE o.id = (r->>'orden_id')::uuid) <> 1 THEN
    RAISE EXCEPTION 'ENSAYO: el comprador no ve su orden';
  END IF;
END
$crear$;
RESET ROLE;

-- 4b. El servidor reserva y aplica la autorizacion.
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
DO $autorizar$
DECLARE
  v_orden uuid := (SELECT valor::uuid FROM ensayo_valores WHERE clave = 'orden');
  v_pi    text := 'pi_ensayo_' || replace(gen_random_uuid()::text, '-', '');
  r       jsonb;
BEGIN
  r := public.pagos_iniciar_reserva(v_orden, (SELECT comprador FROM ensayo_parametros));
  PERFORM public.pagos_registrar_reserva((r->>'operacion_id')::uuid, v_pi);
  r := public.aplicar_evento_pago(jsonb_build_object(
    'tipo', 'reserva.autorizada', 'proveedor', 'falso', 'cuentaExternaId', r->>'cuenta_externa_id',
    'pagoExternoId', v_pi, 'contracargo', NULL, 'cuenta', NULL,
    'pago', jsonb_build_object('estado', 'requiere_captura', 'capturable', (r->>'monto')::integer,
      'capturado', 0, 'reembolsado', 0, 'tresDS', 'authenticated',
      'captureBefore', to_char((now() + interval '7 days') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'porVencimiento', false)));
  IF NOT (r->>'aplicado')::boolean OR r->>'estado' <> 'autorizada' THEN
    RAISE EXCEPTION 'ENSAYO: autorizar devolvio %', r;
  END IF;
  INSERT INTO ensayo_valores VALUES ('pi', v_pi);
END
$autorizar$;
RESET ROLE;

-- 4c. El comprador revela el codigo (solo vive en esta transaccion).
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', (SELECT comprador::text FROM ensayo_parametros), true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', (SELECT comprador FROM ensayo_parametros), 'role', 'authenticated')::text, true);
DO $revelar$
DECLARE
  r jsonb;
BEGIN
  r := public.revelar_codigo_entrega((SELECT valor::uuid FROM ensayo_valores WHERE clave = 'orden'));
  IF coalesce(r->>'codigo', '') !~ '^[0-9]{6}$' THEN
    RAISE EXCEPTION 'ENSAYO: revelar no devolvio un codigo';
  END IF;
  INSERT INTO ensayo_valores VALUES ('codigo', r->>'codigo');
END
$revelar$;
RESET ROLE;

-- 4d. El vendedor valida el codigo.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', (SELECT vendedor::text FROM ensayo_parametros), true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', (SELECT vendedor FROM ensayo_parametros), 'role', 'authenticated')::text, true);
DO $validar$
DECLARE
  r jsonb;
BEGIN
  r := public.validar_codigo_entrega((SELECT valor::uuid FROM ensayo_valores WHERE clave = 'orden'),
                                     (SELECT valor FROM ensayo_valores WHERE clave = 'codigo'));
  IF NOT (r->>'ok')::boolean OR r->>'operacion_id' IS NULL THEN
    RAISE EXCEPTION 'ENSAYO: validar devolvio %', r;
  END IF;
  INSERT INTO ensayo_valores VALUES ('captura', r->>'operacion_id');
END
$validar$;
RESET ROLE;

-- 4e. El servidor registra la captura.
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
DO $cobrar$
DECLARE
  r jsonb;
  v_monto integer := (SELECT o.monto_autorizado FROM public.ordenes_pago o
                       WHERE o.id = (SELECT valor::uuid FROM ensayo_valores WHERE clave = 'orden'));
BEGIN
  r := public.registrar_resultado_operacion((SELECT valor::uuid FROM ensayo_valores WHERE clave = 'captura'), 'ok',
    jsonb_build_object('estado', 'capturado', 'capturable', 0, 'capturado', v_monto, 'reembolsado', 0,
      'tresDS', 'authenticated', 'captureBefore', NULL, 'porVencimiento', false), NULL);
  IF r->>'estado_orden' <> 'cobrada' OR r->>'estado_operacion' <> 'ok' THEN
    RAISE EXCEPTION 'ENSAYO: cobrar devolvio %', r;
  END IF;
END
$cobrar$;
RESET ROLE;

-- 4f. Como postgres: la orden cobrada, la venta completada y la bitacora.
DO $final$
DECLARE
  v_orden uuid := (SELECT valor::uuid FROM ensayo_valores WHERE clave = 'orden');
BEGIN
  IF (SELECT o.estado FROM public.ordenes_pago o WHERE o.id = v_orden) <> 'cobrada' THEN
    RAISE EXCEPTION 'ENSAYO: la orden no quedo cobrada';
  END IF;
  IF (SELECT s.status::text FROM public.sale_confirmations s
       WHERE s.id = (SELECT valor::uuid FROM ensayo_valores WHERE clave = 'venta')) <> 'completed' THEN
    RAISE EXCEPTION 'ENSAYO: la venta no quedo completada';
  END IF;
  IF (SELECT count(*) FROM public.ordenes_historial h WHERE h.orden_id = v_orden) < 4 THEN
    RAISE EXCEPTION 'ENSAYO: bitacora incompleta';
  END IF;
END
$final$;

SELECT 'PASS Pago al recibir: privilegios, funciones, disparadores y recorrido crear -> cobrar. Sin escritura persistente.' AS resultado;

ROLLBACK;
