-- La base de "Mis redes": donde quien vende conecta su propio Instagram, su Messenger o su WhatsApp.
--
-- Todavia no la usa nadie. Solo agrega: unas columnas a los dos canales, un esquema privado con tres tablas y sus
-- funciones. No reemplaza ninguna funcion. Lo que el equipo ya conecto queda como del equipo y sigue igual.
--
-- Como va una conexion. El servidor la empieza a nombre de una tienda y saca un boleto de 15 minutos. El navegador que lo
-- abre queda atado a el. Meta regresa, la llave se guarda por confirmar y la tienda elige cual de sus cuentas conecta. Los
-- pases de ese viaje los tiene el navegador: aqui solo queda su huella (sha256).
--
-- La llave llega cifrada por el servidor (apps/web/lib/redes/cofre.ts). La base no sabe abrirla y no acepta una sin
-- cifrar. Se tira en cuanto sobra: al cancelar, al vencer, al cambiarla por otra, al desconectar o si Meta la rechaza.
--
-- Empezar y terminar los pide el servidor a nombre de la tienda que saca de la sesion, y aqui se vuelve a mirar que venda,
-- que este en el piloto y que no este suspendida. Cancelar lo puede el navegador que hizo el viaje.
--
-- Todo se va con la cuenta (ON DELETE CASCADE): delete_user_data no cambia.
--
-- SE APLICA ANTES DE PUBLICAR LA WEB QUE LA USA. No quita ni cambia nada: la web de hoy sigue igual.
-- Va despues de las dos bandejas (20261217100000 y 20261222235500). Necesita pg_cron: sin la tarea que vence los viajes
-- no se aplica nada.
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede aplicar dos veces.
-- Reversion: docs/rollback/20261228000000_redes_del_vendedor_rollback.sql.
-- Pruebas: scripts/test-redes-del-vendedor-sql.ts y, con dos conexiones a la vez, scripts/test-redes-dos-conexiones.ts.

SET LOCAL lock_timeout = '5s';

DO $antes$
BEGIN
  IF to_regclass('public.canales_whatsapp') IS NULL OR to_regclass('public.canales_meta') IS NULL THEN
    RAISE EXCEPTION 'Faltan las bandejas de WhatsApp o de Instagram y Messenger.';
  END IF;
END
$antes$;

-- ---------------------------------------------------------------------------
-- 1. Lo que ven la tienda y el equipo. Nada secreto: los dos leen la fila entera.
-- ---------------------------------------------------------------------------

ALTER TABLE public.canales_whatsapp
  ADD COLUMN IF NOT EXISTS origen TEXT NOT NULL DEFAULT 'equipo'
    CHECK (origen IN ('equipo', 'vendedor')),
  ADD COLUMN IF NOT EXISTS conexion TEXT NOT NULL DEFAULT 'bien'
    CHECK (conexion IN ('conectando', 'bien', 'reconectar', 'falta_permiso', 'mensajes_apagados', 'desconectada')),
  ADD COLUMN IF NOT EXISTS conexion_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS convive_con_telefono BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.canales_meta
  ADD COLUMN IF NOT EXISTS origen TEXT NOT NULL DEFAULT 'equipo'
    CHECK (origen IN ('equipo', 'vendedor')),
  ADD COLUMN IF NOT EXISTS conexion TEXT NOT NULL DEFAULT 'bien'
    CHECK (conexion IN ('conectando', 'bien', 'reconectar', 'falta_permiso', 'mensajes_apagados', 'desconectada')),
  ADD COLUMN IF NOT EXISTS conexion_at TIMESTAMPTZ;

COMMENT ON COLUMN public.canales_whatsapp.origen IS 'equipo: contesta con la llave de VICINO. vendedor: con la suya.';
COMMENT ON COLUMN public.canales_meta.origen IS 'equipo: contesta con la llave de VICINO. vendedor: con la suya.';
COMMENT ON COLUMN public.canales_whatsapp.conexion_at IS 'Desde cuando esta como dice conexion. Sin fecha en lo que conecto el equipo.';
COMMENT ON COLUMN public.canales_meta.conexion_at IS 'Desde cuando esta como dice conexion. Sin fecha en lo que conecto el equipo.';
COMMENT ON COLUMN public.canales_whatsapp.convive_con_telefono IS 'La tienda sigue usando ese numero en la app WhatsApp Business.';

-- ---------------------------------------------------------------------------
-- 2. Lo privado. Fuera de los esquemas que publica la API, y ni la llave de servidor lo lee directo: solo se llega por
--    las funciones de abajo.
-- ---------------------------------------------------------------------------

CREATE SCHEMA IF NOT EXISTS redes_privadas;
REVOKE ALL ON SCHEMA redes_privadas FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS redes_privadas.habilitados (
  negocio_id     UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  habilitado     BOOLEAN NOT NULL,
  habilitado_por UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS redes_privadas.intentos (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  negocio_id       UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  red              TEXT NOT NULL CHECK (red IN ('instagram', 'messenger', 'whatsapp')),
  superficie       TEXT NOT NULL CHECK (superficie IN ('web', 'app')),
  estado_hash      TEXT NOT NULL UNIQUE CHECK (estado_hash ~ '^[0-9a-f]{64}$'),
  -- El navegador donde se toco Conectar. En la app no viaja: el boleto se abre en otro navegador, el del telefono.
  inicio_hash      TEXT CHECK (inicio_hash ~ '^[0-9a-f]{64}$'),
  -- El navegador que abrio el boleto. Uno por viaje: con el se cancela.
  navegador_hash   TEXT UNIQUE CHECK (navegador_hash ~ '^[0-9a-f]{64}$'),
  comprobante_hash TEXT UNIQUE CHECK (comprobante_hash ~ '^[0-9a-f]{64}$'),
  paso             TEXT NOT NULL DEFAULT 'abierto'
                     CHECK (paso IN ('abierto', 'de_vuelta', 'por_confirmar', 'terminado', 'fallido')),
  motivo           TEXT CHECK (motivo ~ '^[a-z_]{3,40}$'),
  -- [{cuenta_id, nombre, pagina_id | waba_id, convive}]: lo que el servidor vio en Meta con la llave recien dada.
  opciones         JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(opciones) = 'array'),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  vence_at         TIMESTAMPTZ NOT NULL DEFAULT now() + interval '15 minutes',
  CHECK ((superficie = 'web') = (inicio_hash IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS intentos_negocio_reciente_idx
  ON redes_privadas.intentos (negocio_id, created_at DESC);

CREATE TABLE IF NOT EXISTS redes_privadas.llaves (
  id                UUID PRIMARY KEY,  -- lo pone el servidor: entra en el cifrado
  negocio_id        UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  red               TEXT NOT NULL CHECK (red IN ('instagram', 'messenger', 'whatsapp')),
  intento_id        UUID UNIQUE REFERENCES redes_privadas.intentos(id) ON DELETE SET NULL,
  canal_whatsapp_id UUID,
  canal_meta_id     UUID,
  -- v1.<numero de clave maestra>.<nonce>.<sello>.<texto cifrado>. Sin tope de largo, porque Meta no da uno.
  llave_cifrada     TEXT CHECK (llave_cifrada ~
                      '^v1\.[0-9]{1,4}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$'),
  estado            TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'activa', 'retirada')),
  retirada_por      TEXT CHECK (retirada_por IN
                      ('vencio_sin_terminar', 'cancelada', 'reemplazada', 'desconectada', 'revocada')),
  permisos          TEXT[] NOT NULL DEFAULT '{}',
  negocio_meta_id   TEXT CHECK (negocio_meta_id ~ '^[0-9]{5,32}$'),
  configuracion_id  TEXT CHECK (configuracion_id ~ '^[0-9]{5,32}$'),
  vence_at          TIMESTAMPTZ,       -- NULL: Meta dijo que no caduca
  comprobada_at     TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- La llave es de la misma tienda y de la misma red que su canal, por construccion.
  FOREIGN KEY (canal_whatsapp_id, negocio_id)
    REFERENCES public.canales_whatsapp (id, negocio_id) ON DELETE CASCADE,
  FOREIGN KEY (canal_meta_id, negocio_id, red)
    REFERENCES public.canales_meta (id, negocio_id, plataforma) ON DELETE CASCADE,
  CHECK ((estado = 'retirada') = (llave_cifrada IS NULL)),
  CHECK (estado <> 'activa' OR num_nonnulls(canal_whatsapp_id, canal_meta_id) = 1),
  CHECK (canal_whatsapp_id IS NULL OR red = 'whatsapp')
);
CREATE INDEX IF NOT EXISTS llaves_negocio_idx ON redes_privadas.llaves (negocio_id);
CREATE UNIQUE INDEX IF NOT EXISTS llaves_una_activa_por_numero_idx
  ON redes_privadas.llaves (canal_whatsapp_id) WHERE estado = 'activa';
CREATE UNIQUE INDEX IF NOT EXISTS llaves_una_activa_por_cuenta_idx
  ON redes_privadas.llaves (canal_meta_id) WHERE estado = 'activa';

COMMENT ON TABLE redes_privadas.habilitados IS 'Las tiendas que pueden conectar sus redes mientras dure el piloto.';
COMMENT ON TABLE redes_privadas.intentos IS 'Cada viaje a la ventana de Meta. De sus pases solo queda la huella.';
COMMENT ON TABLE redes_privadas.llaves IS 'La llave de cada cuenta conectada, cifrada por el servidor. La base no sabe abrirla.';

ALTER TABLE redes_privadas.habilitados ENABLE ROW LEVEL SECURITY;
ALTER TABLE redes_privadas.intentos    ENABLE ROW LEVEL SECURITY;
ALTER TABLE redes_privadas.llaves      ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA redes_privadas FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Lo que comparten las funciones de abajo. De fuera no las llama nadie.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION redes_privadas.en_el_piloto(p_negocio_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM redes_privadas.habilitados h
      JOIN public.profiles p ON p.id = h.negocio_id
     WHERE h.negocio_id = p_negocio_id AND h.habilitado AND p.es_vendedor IS TRUE);
$$;

-- La suspension se lee del perfil: vicino_guard.cuenta_suspendida() mira la sesion, y el servidor llega sin una.
CREATE OR REPLACE FUNCTION redes_privadas.exigir_que_pueda_conectar(p_negocio_id UUID)
RETURNS VOID LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
  IF NOT redes_privadas.en_el_piloto(p_negocio_id) THEN
    RAISE EXCEPTION E'Conectar redes todav\u00eda no est\u00e1 disponible en tu cuenta.' USING ERRCODE = '42501';
  END IF;
  IF (SELECT p.is_hidden FROM public.profiles p WHERE p.id = p_negocio_id) THEN
    RAISE EXCEPTION E'Tu cuenta est\u00e1 suspendida.' USING ERRCODE = '55000';
  END IF;
END;
$$;

-- A que tienda va la cuenta, para decirlo antes y despues de la ventana de Meta. Dos tiendas pueden llamarse igual: el
-- usuario es unico.
CREATE OR REPLACE FUNCTION redes_privadas.tienda(p_negocio_id UUID)
RETURNS JSONB LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_build_object(
           'tienda', public.profile_public_name(p.nombre, p.es_vendedor, p.seller_type, p.nombre_negocio),
           'usuario', p.username, 'desde', p.created_at)
    FROM public.profiles p WHERE p.id = p_negocio_id;
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA redes_privadas FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. El piloto.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.puedo_conectar_redes()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT redes_privadas.en_el_piloto((SELECT auth.uid()));
$$;

CREATE OR REPLACE FUNCTION public.habilitar_redes_de_vendedor(p_negocio_id UUID, p_habilitado BOOLEAN)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL OR NOT public.has_role(v_uid, 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Solo un administrador puede habilitar esto.' USING ERRCODE = '42501';
  END IF;
  -- Sacar a alguien se puede aunque ya no venda.
  IF p_habilitado IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.profiles WHERE id = p_negocio_id AND (es_vendedor IS TRUE OR NOT p_habilitado)) THEN
    RAISE EXCEPTION 'Ese perfil no existe o no tiene el modo vendedor activo.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO redes_privadas.habilitados (negocio_id, habilitado, habilitado_por)
  VALUES (p_negocio_id, p_habilitado, v_uid)
  ON CONFLICT (negocio_id) DO UPDATE
     SET habilitado = EXCLUDED.habilitado, habilitado_por = EXCLUDED.habilitado_por, updated_at = now();
  -- Se anota aqui, en la misma transaccion que el cambio.
  INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (v_uid, 'redes.habilitar', 'profile', p_negocio_id::text, jsonb_build_object('habilitado', p_habilitado));
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. El viaje. Los pasos los da el servidor.
--    Todas toman las filas en el mismo orden: viaje, canal, llave. Al reves, dos a la vez se esperarian entre si.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.empezar_conexion_de_red(
  p_negocio_id UUID, p_red TEXT, p_superficie TEXT, p_estado_hash TEXT, p_inicio_hash TEXT DEFAULT NULL)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_id UUID;
BEGIN
  PERFORM redes_privadas.exigir_que_pueda_conectar(p_negocio_id);
  -- De uno en uno por tienda: dos a la vez pasarian los dos el tope.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('redes:' || p_negocio_id::text, 0));
  IF (SELECT count(*) FROM redes_privadas.intentos
       WHERE negocio_id = p_negocio_id AND created_at > now() - interval '1 hour') >= 10 THEN
    RAISE EXCEPTION 'Llevas muchos intentos. Espera una hora.' USING ERRCODE = '55000';
  END IF;
  -- La tabla rechaza una red, una superficie o una huella mal escritas, y uno de la web sin la huella de donde empezo.
  INSERT INTO redes_privadas.intentos (negocio_id, red, superficie, estado_hash, inicio_hash)
  VALUES (p_negocio_id, p_red, p_superficie, p_estado_hash, p_inicio_hash)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- Ata el boleto al navegador que lo abre, una sola vez, y dice a que tienda va. En la web solo lo abre el navegador que
-- empezo. NULL si algo no cuadra, y entonces no se gasta.
CREATE OR REPLACE FUNCTION public.abrir_conexion_de_red(p_estado_hash TEXT, p_navegador_hash TEXT, p_inicio_hash TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  UPDATE redes_privadas.intentos
     SET navegador_hash = p_navegador_hash
   WHERE estado_hash = p_estado_hash AND navegador_hash IS NULL AND p_navegador_hash IS NOT NULL
     AND paso = 'abierto' AND vence_at > now()
     AND (superficie = 'app' OR inicio_hash = p_inicio_hash)
  RETURNING jsonb_build_object('red', red) || redes_privadas.tienda(negocio_id);
$$;

-- Meta regreso: el boleto y el navegador, juntos y una sola vez. NULL si algo no cuadra, y entonces no se gasta.
CREATE OR REPLACE FUNCTION public.recibir_vuelta_de_red(p_estado_hash TEXT, p_navegador_hash TEXT)
RETURNS JSONB LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  UPDATE redes_privadas.intentos
     SET paso = 'de_vuelta'
   WHERE estado_hash = p_estado_hash AND navegador_hash = p_navegador_hash
     AND paso = 'abierto' AND vence_at > now()
  RETURNING jsonb_build_object('intento_id', id, 'negocio_id', negocio_id, 'red', red, 'superficie', superficie)
            || redes_privadas.tienda(negocio_id);
$$;

CREATE OR REPLACE FUNCTION public.guardar_llave_de_red(
  p_intento_id UUID, p_llave_id UUID, p_llave_cifrada TEXT, p_permisos TEXT[], p_opciones JSONB, p_comprobante_hash TEXT,
  p_negocio_meta_id TEXT DEFAULT NULL, p_configuracion_id TEXT DEFAULT NULL, p_vence_at TIMESTAMPTZ DEFAULT NULL)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_negocio UUID;
  v_red     TEXT;
BEGIN
  IF p_comprobante_hash IS NULL OR jsonb_typeof(p_opciones) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_opciones) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Faltan datos de la vuelta.' USING ERRCODE = '22023';
  END IF;
  UPDATE redes_privadas.intentos
     SET paso = 'por_confirmar', opciones = p_opciones, comprobante_hash = p_comprobante_hash,
         vence_at = now() + interval '15 minutes'
   WHERE id = p_intento_id AND paso = 'de_vuelta'
  RETURNING negocio_id, red INTO v_negocio, v_red;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ese intento no espera una llave.' USING ERRCODE = '55000';
  END IF;
  INSERT INTO redes_privadas.llaves (id, negocio_id, red, intento_id, llave_cifrada, permisos,
                                     negocio_meta_id, configuracion_id, vence_at, comprobada_at)
  VALUES (p_llave_id, v_negocio, v_red, p_intento_id, p_llave_cifrada, coalesce(p_permisos, '{}'),
          p_negocio_meta_id, p_configuracion_id, p_vence_at, now());
EXCEPTION WHEN integrity_constraint_violation THEN
  -- El aviso original copia la fila entera, con lo que haya llegado como llave. Este no.
  RAISE EXCEPTION 'Esa llave no se guarda: no viene cifrada o le falta un dato.' USING ERRCODE = SQLSTATE;
END;
$$;

CREATE OR REPLACE FUNCTION public.fallar_conexion_de_red(p_intento_id UUID, p_motivo TEXT)
RETURNS VOID LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  UPDATE redes_privadas.intentos SET paso = 'fallido', motivo = p_motivo, opciones = '[]'::jsonb
   WHERE id = p_intento_id AND paso IN ('abierto', 'de_vuelta');
$$;

-- La ultima palabra es de quien dio el permiso en Meta: su navegador cierra el viaje y la llave se tira en ese momento.
-- TRUE: el viaje quedo cerrado sin conectar, ahora o antes. FALSE: ya se conecto, o ese navegador no hizo ninguno.
CREATE OR REPLACE FUNCTION public.cancelar_conexion_de_red(p_navegador_hash TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_id UUID;
BEGIN
  UPDATE redes_privadas.intentos SET paso = 'fallido', motivo = 'cancelada', opciones = '[]'::jsonb
   WHERE navegador_hash = p_navegador_hash AND paso IN ('abierto', 'de_vuelta', 'por_confirmar')
  RETURNING id INTO v_id;
  UPDATE redes_privadas.llaves
     SET estado = 'retirada', retirada_por = 'cancelada', llave_cifrada = NULL, updated_at = now()
   WHERE intento_id = v_id AND estado = 'pendiente';
  RETURN EXISTS (SELECT 1 FROM redes_privadas.intentos WHERE navegador_hash = p_navegador_hash AND paso = 'fallido');
END;
$$;

-- Con la sesion de la tienda que empezo y el comprobante de la vuelta.
CREATE OR REPLACE FUNCTION public.ver_conexion_de_red(p_comprobante_hash TEXT)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('red', i.red, 'vence_at', i.vence_at, 'opciones',
           (SELECT jsonb_agg(jsonb_build_object('cuenta_id', o->>'cuenta_id', 'nombre', o->>'nombre'))
              FROM jsonb_array_elements(i.opciones) o))
    FROM redes_privadas.intentos i
   WHERE i.comprobante_hash = p_comprobante_hash AND i.negocio_id = (SELECT auth.uid())
     AND i.paso = 'por_confirmar' AND i.vence_at > now();
$$;

CREATE OR REPLACE FUNCTION public.terminar_conexion_de_red(p_negocio_id UUID, p_comprobante_hash TEXT, p_cuenta_id TEXT)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_int    redes_privadas.intentos%ROWTYPE;
  v_op     JSONB;
  v_nombre TEXT;
  v_pagina TEXT;
  v_canal  UUID;
BEGIN
  PERFORM redes_privadas.exigir_que_pueda_conectar(p_negocio_id);

  -- El mismo error si no existe o si es de otra tienda: no se dice cual.
  SELECT * INTO v_int FROM redes_privadas.intentos
   WHERE comprobante_hash = p_comprobante_hash AND negocio_id = p_negocio_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION E'No encontramos esta conexi\u00f3n. Empieza de nuevo.' USING ERRCODE = 'P0002';
  END IF;
  IF v_int.paso <> 'por_confirmar' OR v_int.vence_at <= now() THEN
    RAISE EXCEPTION E'Esta conexi\u00f3n ya se us\u00f3 o se venci\u00f3. Empieza de nuevo.' USING ERRCODE = '55000';
  END IF;
  SELECT o INTO v_op FROM jsonb_array_elements(v_int.opciones) o WHERE o->>'cuenta_id' = p_cuenta_id LIMIT 1;
  IF v_op IS NULL THEN
    RAISE EXCEPTION 'Esa cuenta no es de las que compartiste.' USING ERRCODE = '22023';
  END IF;
  v_nombre := nullif(btrim(v_op->>'nombre'), '');

  -- ON CONFLICT no toca `estado`: si el equipo lo pauso, reconectar no quita la pausa.
  IF v_int.red = 'whatsapp' THEN
    BEGIN
      INSERT INTO public.canales_whatsapp AS c
             (negocio_id, phone_number_id, waba_id, numero_mostrado, conectado_por, origen, conexion, conexion_at, convive_con_telefono)
      VALUES (p_negocio_id, p_cuenta_id, v_op->>'waba_id',
              CASE WHEN v_nombre ~ '^\+?[0-9][0-9 ()-]{5,23}$' THEN v_nombre END,
              p_negocio_id, 'vendedor', 'conectando', now(), coalesce((v_op->>'convive')::boolean, false))
      ON CONFLICT (phone_number_id) DO UPDATE
         SET waba_id = EXCLUDED.waba_id,
             numero_mostrado = coalesce(EXCLUDED.numero_mostrado, c.numero_mostrado),
             conectado_por = EXCLUDED.conectado_por, origen = 'vendedor', conexion = 'conectando',
             conexion_at = now(), convive_con_telefono = EXCLUDED.convive_con_telefono, updated_at = now()
       WHERE c.negocio_id = p_negocio_id
      RETURNING c.id INTO v_canal;
    EXCEPTION WHEN unique_violation THEN
      -- Un numero por tienda (UNIQUE de negocio_id). Tambien si conecta dos a la vez: aqui choca el segundo.
      RAISE EXCEPTION E'Ya tienes otro n\u00famero conectado. Quita ese primero.' USING ERRCODE = '23505';
    END;
  ELSE
    -- El mismo candado que toma el aviso de Meta al guardar un mensaje, y el equipo al conectar una cuenta.
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('meta:webhook'));
    v_pagina := coalesce(v_op->>'pagina_id', p_cuenta_id);
    IF EXISTS (SELECT 1 FROM public.canales_meta
                WHERE negocio_id = p_negocio_id AND plataforma = v_int.red AND cuenta_id <> p_cuenta_id) THEN
      RAISE EXCEPTION 'Ya tienes otra cuenta conectada. Quita esa primero.' USING ERRCODE = '23505';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.canales_meta WHERE pagina_id = v_pagina AND negocio_id <> p_negocio_id) THEN
      INSERT INTO public.canales_meta AS c
             (negocio_id, plataforma, cuenta_id, pagina_id, nombre_mostrado, conectado_por, origen, conexion, conexion_at)
      VALUES (p_negocio_id, v_int.red, p_cuenta_id, v_pagina, left(v_nombre, 100), p_negocio_id, 'vendedor', 'conectando', now())
      ON CONFLICT (plataforma, cuenta_id) DO UPDATE
         SET pagina_id = EXCLUDED.pagina_id,
             nombre_mostrado = coalesce(EXCLUDED.nombre_mostrado, c.nombre_mostrado),
             conectado_por = EXCLUDED.conectado_por, origen = 'vendedor', conexion = 'conectando',
             conexion_at = now(), updated_at = now()
       WHERE c.negocio_id = p_negocio_id
      RETURNING c.id INTO v_canal;
    END IF;
  END IF;
  IF v_canal IS NULL THEN
    RAISE EXCEPTION E'Esa cuenta ya est\u00e1 conectada a otra tienda de VICINO.' USING ERRCODE = '23505';
  END IF;

  UPDATE redes_privadas.llaves
     SET estado = 'retirada', retirada_por = 'reemplazada', llave_cifrada = NULL, updated_at = now()
   WHERE estado = 'activa' AND (canal_whatsapp_id = v_canal OR canal_meta_id = v_canal);
  UPDATE redes_privadas.llaves
     SET estado = 'activa', updated_at = now(),
         canal_whatsapp_id = CASE WHEN v_int.red = 'whatsapp' THEN v_canal END,
         canal_meta_id     = CASE WHEN v_int.red <> 'whatsapp' THEN v_canal END
   WHERE intento_id = v_int.id AND estado = 'pendiente';
  IF NOT FOUND THEN
    RAISE EXCEPTION E'Esta conexi\u00f3n se venci\u00f3. Empieza de nuevo.' USING ERRCODE = '55000';
  END IF;
  UPDATE redes_privadas.intentos SET paso = 'terminado', opciones = '[]'::jsonb WHERE id = v_int.id;
  RETURN v_canal;
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. Usar, revisar y soltar.
-- ---------------------------------------------------------------------------

-- La tienda va explicita: el servidor pasa la de la sesion, y si el canal no es suyo no hay fila.
CREATE OR REPLACE FUNCTION public.leer_llave_de_red(p_red TEXT, p_canal_id UUID, p_negocio_id UUID)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('llave_id', l.id, 'llave_cifrada', l.llave_cifrada, 'vence_at', l.vence_at)
    FROM redes_privadas.llaves l
   WHERE l.estado = 'activa' AND l.red = p_red AND l.negocio_id = p_negocio_id
     AND p_canal_id = coalesce(l.canal_whatsapp_id, l.canal_meta_id);
$$;

CREATE OR REPLACE FUNCTION public.llaves_de_red_por_revisar(p_limite INTEGER)
RETURNS TABLE (llave_id UUID, red TEXT, canal_id UUID, negocio_id UUID, llave_cifrada TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT l.id, l.red, coalesce(l.canal_whatsapp_id, l.canal_meta_id), l.negocio_id, l.llave_cifrada
    FROM redes_privadas.llaves l
   WHERE l.estado = 'activa' AND (l.comprobada_at IS NULL OR l.comprobada_at < now() - interval '20 hours')
   ORDER BY l.comprobada_at NULLS FIRST
   LIMIT least(greatest(p_limite, 1), 200);
$$;

-- Lo que contesto Meta sobre UNA llave, no sobre el canal: la respuesta tardia de una llave vieja no toca a la nueva.
-- 'reconectar' es que Meta la rechazo, y se tira en ese momento.
CREATE OR REPLACE FUNCTION public.anotar_conexion_de_red(p_llave_id UUID, p_conexion TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_whatsapp UUID;
  v_meta     UUID;
BEGIN
  IF p_conexion IS NULL OR p_conexion NOT IN ('bien', 'reconectar', 'falta_permiso', 'mensajes_apagados') THEN
    RAISE EXCEPTION 'Ese no es un resultado de revisar una llave.' USING ERRCODE = '22023';
  END IF;
  -- El canal antes que la llave, como al terminar y al desconectar.
  SELECT canal_whatsapp_id, canal_meta_id INTO v_whatsapp, v_meta
    FROM redes_privadas.llaves WHERE id = p_llave_id AND estado = 'activa';
  PERFORM 1 FROM public.canales_whatsapp WHERE id = v_whatsapp FOR NO KEY UPDATE;
  PERFORM 1 FROM public.canales_meta     WHERE id = v_meta     FOR NO KEY UPDATE;
  UPDATE redes_privadas.llaves
     SET comprobada_at = now(), updated_at = now(),
         estado        = CASE WHEN p_conexion = 'reconectar' THEN 'retirada' ELSE estado END,
         retirada_por  = CASE WHEN p_conexion = 'reconectar' THEN 'revocada' END,
         llave_cifrada = CASE WHEN p_conexion = 'reconectar' THEN NULL ELSE llave_cifrada END
   WHERE id = p_llave_id AND estado = 'activa';
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  -- Si sigue igual no se toca: conexion_at dice desde cuando esta asi, no cuando se reviso.
  UPDATE public.canales_whatsapp SET conexion = p_conexion, conexion_at = now() WHERE id = v_whatsapp AND conexion <> p_conexion;
  UPDATE public.canales_meta     SET conexion = p_conexion, conexion_at = now() WHERE id = v_meta     AND conexion <> p_conexion;
  RETURN true;
END;
$$;

-- Cambio de clave maestra: solo si nadie cambio la llave mientras tanto.
CREATE OR REPLACE FUNCTION public.recifrar_llave_de_red(p_llave_id UUID, p_anterior TEXT, p_nueva TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE redes_privadas.llaves SET llave_cifrada = p_nueva, updated_at = now()
   WHERE id = p_llave_id AND estado = 'activa' AND llave_cifrada = p_anterior;
  RETURN FOUND;
EXCEPTION WHEN check_violation THEN
  -- Sin la fila, como en guardar_llave_de_red.
  RAISE EXCEPTION 'Esa llave no viene cifrada.' USING ERRCODE = '23514';
END;
$$;

-- Meta prende y apaga los avisos por cuenta de WhatsApp, no por numero: antes de apagarlos hay que saber si otra tienda
-- sigue en esa cuenta. Cuentan los numeros que conecto el equipo.
CREATE OR REPLACE FUNCTION public.otra_tienda_usa_la_cuenta_de_whatsapp(p_waba_id TEXT, p_negocio_id UUID)
RETURNS BOOLEAN LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
  -- Sin alguno de los dos la respuesta seria "no", y con un "no" se apagan.
  IF p_waba_id IS NULL OR p_negocio_id IS NULL THEN
    RAISE EXCEPTION 'Falta la cuenta de WhatsApp o la tienda.' USING ERRCODE = '22023';
  END IF;
  RETURN EXISTS (SELECT 1 FROM public.canales_whatsapp
                  WHERE waba_id = p_waba_id AND negocio_id <> p_negocio_id AND conexion <> 'desconectada');
END;
$$;

-- Tambien con la cuenta suspendida: retirar un permiso no se le niega a nadie.
CREATE OR REPLACE FUNCTION public.desconectar_mi_red(p_red TEXT, p_canal_id UUID)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_mia BOOLEAN;
BEGIN
  IF p_red = 'whatsapp' THEN
    UPDATE public.canales_whatsapp SET conexion = 'desconectada', conexion_at = now()
     WHERE id = p_canal_id AND negocio_id = v_uid AND origen = 'vendedor';
  ELSE
    UPDATE public.canales_meta SET conexion = 'desconectada', conexion_at = now()
     WHERE id = p_canal_id AND plataforma = p_red AND negocio_id = v_uid AND origen = 'vendedor';
  END IF;
  v_mia := FOUND;
  IF v_mia THEN
    UPDATE redes_privadas.llaves
       SET estado = 'retirada', retirada_por = 'desconectada', llave_cifrada = NULL, updated_at = now()
     WHERE estado = 'activa' AND negocio_id = v_uid
       AND p_canal_id = coalesce(canal_whatsapp_id, canal_meta_id);
  END IF;
  RETURN v_mia;
END;
$$;

-- Lo que nadie termino. La corre pg_cron, y el servidor la puede pedir en su revision diaria.
CREATE OR REPLACE FUNCTION public.vencer_conexiones_de_red()
RETURNS VOID LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  UPDATE redes_privadas.intentos
     SET paso = 'fallido', motivo = 'vencida', opciones = '[]'::jsonb
   WHERE paso IN ('abierto', 'de_vuelta', 'por_confirmar') AND vence_at <= now();
  -- Una llave por confirmar vale mientras su viaje espera que la confirmen.
  UPDATE redes_privadas.llaves l
     SET estado = 'retirada', retirada_por = 'vencio_sin_terminar', llave_cifrada = NULL, updated_at = now()
   WHERE l.estado = 'pendiente' AND NOT EXISTS (
           SELECT 1 FROM redes_privadas.intentos i WHERE i.id = l.intento_id AND i.paso = 'por_confirmar');
$$;

-- ---------------------------------------------------------------------------
-- 7. Quien ejecuta que. Supabase abre a todos lo que nace en public: se cierra, se abre a uno solo y se comprueba.
-- ---------------------------------------------------------------------------

DO $permisos$
DECLARE
  v     RECORD;
  v_rol TEXT;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.puedo_conectar_redes()', 'authenticated'),
      ('public.habilitar_redes_de_vendedor(uuid,boolean)', 'authenticated'),
      ('public.ver_conexion_de_red(text)', 'authenticated'),
      ('public.desconectar_mi_red(text,uuid)', 'authenticated'),
      ('public.empezar_conexion_de_red(uuid,text,text,text,text)', 'service_role'),
      ('public.abrir_conexion_de_red(text,text,text)', 'service_role'),
      ('public.recibir_vuelta_de_red(text,text)', 'service_role'),
      ('public.guardar_llave_de_red(uuid,uuid,text,text[],jsonb,text,text,text,timestamptz)', 'service_role'),
      ('public.fallar_conexion_de_red(uuid,text)', 'service_role'),
      ('public.cancelar_conexion_de_red(text)', 'service_role'),
      ('public.terminar_conexion_de_red(uuid,text,text)', 'service_role'),
      ('public.leer_llave_de_red(text,uuid,uuid)', 'service_role'),
      ('public.llaves_de_red_por_revisar(integer)', 'service_role'),
      ('public.anotar_conexion_de_red(uuid,text)', 'service_role'),
      ('public.recifrar_llave_de_red(uuid,text,text)', 'service_role'),
      ('public.otra_tienda_usa_la_cuenta_de_whatsapp(text,uuid)', 'service_role'),
      ('public.vencer_conexiones_de_red()', 'service_role')
    ) AS t(funcion, rol)
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', v.funcion);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', v.funcion, v.rol);
    FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(v_rol, v.funcion, 'EXECUTE') <> (v_rol = v.rol) THEN
        RAISE EXCEPTION '%: permisos inesperados para %', v.funcion, v_rol;
      END IF;
    END LOOP;
  END LOOP;
END
$permisos$;

DO $cron$
BEGIN
  IF to_regprocedure('cron.schedule(text,text,text)') IS NOT NULL THEN
    PERFORM cron.schedule('vencer-conexiones-de-red', '*/10 * * * *', 'SELECT public.vencer_conexiones_de_red()');
  END IF;
END
$cron$;

-- ---------------------------------------------------------------------------
-- 8. Lo que tiene que quedar. Si algo no cuadra, no se aplica nada.
-- ---------------------------------------------------------------------------

DO $verify$
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_class c
       WHERE c.relnamespace = 'redes_privadas'::regnamespace AND c.relkind = 'r' AND c.relrowsecurity) <> 3 THEN
    RAISE EXCEPTION 'redes_privadas: alguna tabla quedo sin RLS';
  END IF;
  -- Fuera de quien las creo, nadie tiene nada en el esquema, en sus tablas ni en sus funciones.
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r WHERE has_schema_privilege(r, 'redes_privadas', 'USAGE'))
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_class c, aclexplode(c.relacl) a
                 WHERE c.relnamespace = 'redes_privadas'::regnamespace AND a.grantee <> c.relowner)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                 WHERE p.pronamespace = 'redes_privadas'::regnamespace AND a.grantee <> p.proowner) THEN
    RAISE EXCEPTION 'redes_privadas: permisos inesperados';
  END IF;
  -- Por si una funcion nueva se queda fuera de la lista de arriba.
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
              WHERE p.prosrc LIKE '%redes_privadas%' AND has_function_privilege('anon', p.oid, 'EXECUTE')) THEN
    RAISE EXCEPTION 'redes_privadas: se llega sin sesion por alguna funcion';
  END IF;
  -- Sin esta tarea, la llave que nadie confirma se quedaria guardada.
  IF to_regclass('cron.job') IS NULL THEN
    RAISE EXCEPTION 'falta pg_cron: sin el nadie vence las conexiones a medias';
  END IF;
  IF (SELECT count(*) FROM cron.job j
       WHERE j.jobname = 'vencer-conexiones-de-red' AND j.schedule = '*/10 * * * *'
         AND j.command = 'SELECT public.vencer_conexiones_de_red()') <> 1 THEN
    RAISE EXCEPTION 'la tarea vencer-conexiones-de-red no quedo programada una sola vez';
  END IF;
END
$verify$;

NOTIFY pgrst, 'reload schema';
