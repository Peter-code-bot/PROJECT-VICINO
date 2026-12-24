-- "Mis redes": cuando quien conecto una cuenta le quita el permiso a VICINO en Meta, o pide que se borre lo suyo.
--
-- Meta le avisa a la web, y de la persona solo dice el numero que tiene para esta app. Solo agrega:
--
--   llaves.usuario_meta_id     de quien es cada llave segun Meta. Lo anota otra funcion justo despues de guardarla: con mas
--                              parametros en guardar_llave_de_red habria dos, y la API no sabria a cual llamar.
--   solicitudes_de_borrado     una abierta por persona. Con su codigo se ve como va.
--   quitar_permiso_de_meta     tira sus llaves y deja sus cuentas por reconectar, como anotar_conexion_de_red.
--   pedir_borrado_de_meta      tambien las tira, pero deja sus cuentas desconectadas (lo que llegue ya no se guarda) y abre
--                              la solicitud.
--   ver_solicitud_de_borrado   cuando llego, si aqui habia algo suyo y si ya termino. Ni de quien es ni de que red.
--
-- LO GUARDADO NO SE BORRA AQUI. Las conversaciones y los nombres de esas cuentas siguen donde estan: borrarlos y despues
-- terminar la solicitud es otra entrega. La tabla ya exige que al terminarla no quede de quien era, y lo quita de sus llaves.
--
-- Un aviso vale para lo que existia cuando Meta lo firmo. Repetido o atrasado no tira lo que esa persona conecto despues.
-- Nada depende de que lleguen: Meta no dice que numero manda si la llave es de un portafolio, y la revision diaria ya nota
-- una que dejo de servir.
--
-- En WhatsApp la llave se tira igual. Que su bandeja deje de guardar va con la entrega que permita conectar un numero.
--
-- SE APLICA ANTES DE PUBLICAR LA WEB QUE LA USA. La web de hoy sigue igual.
-- Va despues de 20261228000000 y 20261228001000. Con esta puesta, la primera ya no se puede repetir: espera tres tablas.
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede aplicar dos veces.
-- Reversion: docs/rollback/20261229000300_avisos_de_meta_rollback.sql. Va antes que las de aquellas dos.
-- Prueba: scripts/test-avisos-de-meta-sql.ts.

SET LOCAL lock_timeout = '5s';

DO $antes$
BEGIN
  IF to_regclass('redes_privadas.llaves') IS NULL THEN
    RAISE EXCEPTION 'Falta 20261228000000_redes_del_vendedor.';
  END IF;
  -- Sin ella, lo que llega de una cuenta desconectada se sigue guardando.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.meta_ingerir_evento(text,text,jsonb)') AND p.prosrc LIKE '%conectada_at%') THEN
    RAISE EXCEPTION 'Falta 20261228001000_redes_soltar_una_cuenta.';
  END IF;
END
$antes$;

-- ---------------------------------------------------------------------------
-- 1. De quien es cada llave, y las solicitudes. Privado, como el resto del esquema.
-- ---------------------------------------------------------------------------

ALTER TABLE redes_privadas.llaves
  ADD COLUMN IF NOT EXISTS usuario_meta_id TEXT CHECK (usuario_meta_id ~ '^[0-9]{5,32}$');

COMMENT ON COLUMN redes_privadas.llaves.usuario_meta_id IS
  'De quien es segun Meta. Se queda en las retiradas, hasta que se termina su solicitud: con ella se encuentran las cuentas de quien pide el borrado.';

CREATE TABLE IF NOT EXISTS redes_privadas.solicitudes_de_borrado (
  -- Al azar: no sale de quien es.
  codigo          TEXT PRIMARY KEY DEFAULT replace(gen_random_uuid()::text, '-', '') CHECK (codigo ~ '^[0-9a-f]{32}$'),
  -- Una abierta por persona. Las terminadas lo tienen vacio, y los vacios no chocan.
  usuario_meta_id TEXT UNIQUE CHECK (usuario_meta_id ~ '^[0-9]{5,32}$'),
  -- Si habia una llave suya, aunque ya no sirviera. Si no, no se quito nada, y puede tener una cuenta sin anotar de quien es.
  encontrada      BOOLEAN NOT NULL,
  firmada_at      TIMESTAMPTZ NOT NULL,
  recibida_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Cuando se desconectaron sus cuentas. Mientras el aviso llegaba se pudo guardar algo mas.
  cortada_at      TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  terminada_at    TIMESTAMPTZ,
  CHECK ((terminada_at IS NULL) = (usuario_meta_id IS NOT NULL))
);

COMMENT ON TABLE redes_privadas.solicitudes_de_borrado IS
  'Quien pidio en Meta que se borre lo suyo. Falta borrar lo que se guardo de sus cuentas hasta cortada_at; al terminarla, despues, se vacia de quien era.';

ALTER TABLE redes_privadas.solicitudes_de_borrado ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE redes_privadas.solicitudes_de_borrado FROM PUBLIC, anon, authenticated, service_role;

-- La termine quien la termine, tampoco queda en las llaves que se le tiraron. En las que dio despues, si.
CREATE OR REPLACE FUNCTION redes_privadas.olvidar_de_quien_era()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE redes_privadas.llaves SET usuario_meta_id = NULL
   WHERE usuario_meta_id = OLD.usuario_meta_id AND estado = 'retirada' AND created_at <= OLD.firmada_at + interval '1 minute';
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION redes_privadas.olvidar_de_quien_era() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER al_terminarla
  AFTER UPDATE ON redes_privadas.solicitudes_de_borrado
  FOR EACH ROW WHEN (OLD.usuario_meta_id IS NOT NULL AND NEW.usuario_meta_id IS NULL)
  EXECUTE FUNCTION redes_privadas.olvidar_de_quien_era();

-- ---------------------------------------------------------------------------
-- 2. Lo que comparten los dos avisos. Toma las filas en el orden de siempre: viaje, canal, llave.
-- ---------------------------------------------------------------------------

-- Contesta cuantas llaves tiro, en uso y por confirmar. NULL: de antes de ese aviso no hay ninguna suya, ni retirada.
CREATE OR REPLACE FUNCTION redes_privadas.retirar_lo_de(p_usuario_meta_id TEXT, p_firmada_at TIMESTAMPTZ, p_conexion TEXT)
RETURNS INTEGER LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  -- El minuto es por los relojes: el de Meta y el de aqui no van iguales.
  v_hasta     TIMESTAMPTZ := p_firmada_at + interval '1 minute';
  v_canales   UUID[];
  v_retiradas INTEGER;
BEGIN
  IF p_usuario_meta_id IS NULL OR p_usuario_meta_id !~ '^[0-9]{5,32}$' OR p_firmada_at IS NULL THEN
    RAISE EXCEPTION 'El aviso no dice bien de quien es o cuando se firmo.' USING ERRCODE = '22023';
  END IF;

  UPDATE redes_privadas.intentos SET paso = 'fallido', motivo = 'cancelada', opciones = '[]'::jsonb
   WHERE paso = 'por_confirmar' AND id IN (
           SELECT l.intento_id FROM redes_privadas.llaves l
            WHERE l.usuario_meta_id = p_usuario_meta_id AND l.estado = 'pendiente' AND l.created_at <= v_hasta);

  PERFORM 1 FROM public.canales_whatsapp WHERE id IN (
            SELECT l.canal_whatsapp_id FROM redes_privadas.llaves l WHERE l.usuario_meta_id = p_usuario_meta_id)
    ORDER BY id FOR NO KEY UPDATE;
  PERFORM 1 FROM public.canales_meta WHERE id IN (
            SELECT l.canal_meta_id FROM redes_privadas.llaves l WHERE l.usuario_meta_id = p_usuario_meta_id)
    ORDER BY id FOR NO KEY UPDATE;
  -- Sus cuentas son las que tienen su llave en uso, y las que la tuvieron al ultimo: el otro aviso pudo llegar antes y ya la
  -- tiro. Si despues la conecto alguien mas, o ella misma, ya no entra. A la reemplazada le siguio otra, aunque su hora diga lo
  -- contrario: cada hora es la de cuando empezo quien la cambio, y dos a la vez las pueden dejar al reves.
  SELECT array_agg(u.canal) INTO v_canales
    FROM (SELECT DISTINCT ON (x.canal) x.canal, x.usuario_meta_id, x.created_at
            FROM (SELECT coalesce(l.canal_whatsapp_id, l.canal_meta_id) AS canal, l.* FROM redes_privadas.llaves l) x
           WHERE x.canal IS NOT NULL
           ORDER BY x.canal, x.estado = 'activa' DESC, x.retirada_por IS NOT DISTINCT FROM 'reemplazada', x.updated_at DESC) u
   WHERE u.usuario_meta_id = p_usuario_meta_id AND u.created_at <= v_hasta;
  -- La que ya solto su tienda se queda suelta.
  UPDATE public.canales_whatsapp SET conexion = p_conexion, conexion_at = now()
   WHERE id = ANY (v_canales) AND conexion NOT IN (p_conexion, 'desconectada');
  UPDATE public.canales_meta SET conexion = p_conexion, conexion_at = now()
   WHERE id = ANY (v_canales) AND conexion NOT IN (p_conexion, 'desconectada');

  UPDATE redes_privadas.llaves
     SET estado = 'retirada', retirada_por = CASE estado WHEN 'activa' THEN 'revocada' ELSE 'cancelada' END,
         llave_cifrada = NULL, updated_at = now()
   WHERE usuario_meta_id = p_usuario_meta_id AND estado <> 'retirada' AND created_at <= v_hasta;
  GET DIAGNOSTICS v_retiradas = ROW_COUNT;
  RETURN CASE WHEN EXISTS (SELECT 1 FROM redes_privadas.llaves WHERE usuario_meta_id = p_usuario_meta_id AND created_at <= v_hasta)
              THEN v_retiradas END;
END;
$$;

REVOKE ALL ON FUNCTION redes_privadas.retirar_lo_de(TEXT, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Lo que pide el servidor.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.anotar_usuario_de_llave(p_llave_id UUID, p_usuario_meta_id TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE redes_privadas.llaves SET usuario_meta_id = p_usuario_meta_id, updated_at = now()
   WHERE id = p_llave_id AND estado <> 'retirada' AND p_usuario_meta_id IS NOT NULL;
  RETURN FOUND;
EXCEPTION WHEN check_violation THEN
  -- El aviso original copia la fila entera, con la llave. Este no.
  RAISE EXCEPTION 'Ese no es un usuario de Meta.' USING ERRCODE = '23514';
END;
$$;

CREATE OR REPLACE FUNCTION public.quitar_permiso_de_meta(p_usuario_meta_id TEXT, p_firmada_at TIMESTAMPTZ)
RETURNS INTEGER LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT redes_privadas.retirar_lo_de(p_usuario_meta_id, p_firmada_at, 'reconectar');
$$;

CREATE OR REPLACE FUNCTION public.pedir_borrado_de_meta(p_usuario_meta_id TEXT, p_firmada_at TIMESTAMPTZ)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_encontrada BOOLEAN := redes_privadas.retirar_lo_de(p_usuario_meta_id, p_firmada_at, 'desconectada') IS NOT NULL;
  v_solicitud  JSONB;
BEGIN
  -- Tambien de quien aqui no se conoce: su llave pudo guardarse sin anotar de quien era.
  INSERT INTO redes_privadas.solicitudes_de_borrado AS s (usuario_meta_id, encontrada, firmada_at)
  VALUES (p_usuario_meta_id, v_encontrada, p_firmada_at)
  -- El corte solo se mueve si lo volvio a pedir: repetido no alcanza lo que conecto despues.
  ON CONFLICT (usuario_meta_id) DO UPDATE
     SET encontrada = s.encontrada OR EXCLUDED.encontrada,
         cortada_at = CASE WHEN EXCLUDED.firmada_at > s.firmada_at THEN EXCLUDED.cortada_at ELSE s.cortada_at END,
         firmada_at = greatest(s.firmada_at, EXCLUDED.firmada_at)
  RETURNING jsonb_build_object('codigo', s.codigo, 'encontrada', s.encontrada) INTO v_solicitud;
  RETURN v_solicitud;
END;
$$;

COMMENT ON FUNCTION public.pedir_borrado_de_meta(TEXT, TIMESTAMPTZ) IS
  'Tira las llaves de esa persona, desconecta sus cuentas y contesta el codigo de su solicitud y si habia algo suyo. No borra lo que se guardo de ellas.';

CREATE OR REPLACE FUNCTION public.ver_solicitud_de_borrado(p_codigo TEXT)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('recibida_at', s.recibida_at, 'encontrada', s.encontrada, 'terminada', s.terminada_at IS NOT NULL)
    FROM redes_privadas.solicitudes_de_borrado s WHERE s.codigo = p_codigo;
$$;

DO $permisos$
DECLARE
  v_funcion TEXT;
  v_rol     TEXT;
BEGIN
  FOREACH v_funcion IN ARRAY ARRAY[
    'public.anotar_usuario_de_llave(uuid,text)',
    'public.quitar_permiso_de_meta(text,timestamptz)',
    'public.pedir_borrado_de_meta(text,timestamptz)',
    'public.ver_solicitud_de_borrado(text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', v_funcion);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_funcion);
    FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(v_rol, v_funcion, 'EXECUTE') <> (v_rol = 'service_role') THEN
        RAISE EXCEPTION '%: permisos inesperados para %', v_funcion, v_rol;
      END IF;
    END LOOP;
  END LOOP;
END
$permisos$;

-- ---------------------------------------------------------------------------
-- 4. Lo que tiene que quedar. Si algo no cuadra, no se aplica nada.
-- ---------------------------------------------------------------------------

DO $verify$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_class c
              WHERE c.relnamespace = 'redes_privadas'::regnamespace AND c.relkind = 'r' AND NOT c.relrowsecurity) THEN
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
END
$verify$;

NOTIFY pgrst, 'reload schema';
