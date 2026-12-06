-- Mensajes: tope de 2000 caracteres y limite de ritmo por autor en la base.
--
-- sendMessage (apps/web/app/(marketplace)/chat/actions.ts) corta el texto en
-- 2000 caracteres y pasa por writeRateLimit (Upstash: 30 escrituras por minuto
-- y usuario, compartidas con las demas acciones). Un INSERT directo por
-- PostgREST con la sesion del usuario se salta las dos cosas, y Upstash falla
-- abierto: si no responde, no frena a nadie. La base no tenia ni tope ni
-- limite. Se reproduce en scripts/test-mensajes-largo-y-ritmo-sql.ts; contra
-- produccion se mide con scripts/sql/medir-largo-y-ritmo-de-mensajes.sql.
--
--   1. Tope: messages_texto_hasta_2000, CHECK (char_length(texto) <= 2000).
--      char_length cuenta caracteres y la app cuenta unidades UTF-16 (un emoji
--      vale 2 alli), asi que la base nunca rechaza lo que la app acepta. Vale
--      para todos los roles, tambien para los RPC: un titulo de producto de
--      mas de ~1900 caracteres haria fallar los avisos de compra y venta de
--      ese producto (la app limita el titulo a 120).
--      Va NOT VALID para no validar la tabla entera con el candado puesto.
--      Pero NOT VALID tambien se exige en cada UPDATE de una fila vieja, y
--      mark_messages_as_read actualiza filas viejas: por eso la migracion se
--      niega si ya hay algun texto de mas de 2000. Si los hay, hay que decidir
--      antes que hacer con ellos (recortarlos es borrar parte de un mensaje).
--      El VALIDATE va despues, en otra migracion.
--   2. Ritmo: el trigger ab_guard_message_rate_insert rechaza con PT429 (HTTP
--      429 por PostgREST) el mensaje que pasaria de 30 en un minuto o de 300
--      en una hora del mismo autor. Solo frena a anon y authenticated, los
--      roles de la API: service_role es codigo propio del servidor, y los RPC
--      SECURITY DEFINER escriben los avisos de compra y venta con sus propias
--      reglas. PT429 y no 23514: sendMessage traduce 23514 a "El mensaje o sus
--      fotos no son validos" y muestra tal cual el texto de los demas errores.
--   3. Indice (autor_id, created_at) para contar sin recorrer la tabla.
--
-- Depende de 20261206200000: el limite cuenta por autor_id y created_at, y
-- solo es exacto si el cliente no los fija, no los cambia y no borra
-- mensajes. Si eso no se cumple, la migracion se niega.
--
-- Sin BEGIN/COMMIT propio: scripts/apply-migration.mjs envuelve el archivo y
-- su fila del ledger en una sola transaccion. Idempotente.
-- Reversion: docs/rollback/20261206210000_mensajes_largo_y_ritmo_rollback.sql

-- messages queda cerrada desde el principio: entre la revision de abajo y el
-- CHECK no puede entrar un texto largo, y no hay que subir de candado a mitad
-- de camino. Tambien frena las lecturas del chat mientras dura (el conteo y el
-- indice: segundos con el tamano de la fila 3 de la medicion). Si el candado
-- no llega en 5 s, la migracion falla sin cambiar nada y se reintenta.
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.messages IN ACCESS EXCLUSIVE MODE;

-- ---------------------------------------------------------------------------
-- Premisas: si alguna falla, no se cambia nada
-- ---------------------------------------------------------------------------
DO $premisas$
DECLARE
  v_rol text;
  v_largos bigint;
BEGIN
  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_column_privilege(v_rol, 'public.messages', 'created_at', 'INSERT')
       OR has_column_privilege(v_rol, 'public.messages', 'created_at', 'UPDATE')
       OR has_column_privilege(v_rol, 'public.messages', 'autor_id', 'UPDATE')
       OR has_table_privilege(v_rol, 'public.messages', 'DELETE') THEN
      RAISE EXCEPTION '% todavia puede fijar o cambiar created_at o autor_id, o borrar mensajes: falta aplicar 20261206200000', v_rol;
    END IF;
  END LOOP;

  SELECT count(*) INTO v_largos FROM public.messages WHERE char_length(texto) > 2000;
  IF v_largos > 0 THEN
    RAISE EXCEPTION 'messages tiene % mensaje(s) de mas de 2000 caracteres: con el tope NOT VALID fallaria cualquier UPDATE de esas filas, como mark_messages_as_read. Ver el encabezado de 20261206210000.', v_largos;
  END IF;
END;
$premisas$;

-- ---------------------------------------------------------------------------
-- 1. Tope de largo y 3. indice
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_messages_autor_created_at
  ON public.messages (autor_id, created_at);

DO $tope$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
                  WHERE conrelid = 'public.messages'::regclass
                    AND conname = 'messages_texto_hasta_2000') THEN
    ALTER TABLE public.messages
      ADD CONSTRAINT messages_texto_hasta_2000
      CHECK (char_length(texto) <= 2000) NOT VALID;
  END IF;
END;
$tope$;

-- ---------------------------------------------------------------------------
-- 2. Ritmo: 30 mensajes por minuto y 300 por hora por autor, desde la API
-- ---------------------------------------------------------------------------
-- El conteo va en un helper DEFINER: la RLS de messages podria esconderle al
-- autor parte de sus propias filas (las ocultas por moderacion, por ejemplo)
-- y el limite contaria de menos. vicino_guard no esta expuesto por PostgREST
-- (supabase/config.toml), asi que el helper no es un RPC.
-- VOLATILE a proposito: cada consulta toma una foto nueva, asi el conteo de
-- despues del candado ve el envio que otra transaccion acaba de confirmar.
-- Con STABLE usaria la foto de antes del candado y dos envios a la vez del
-- mismo autor podrian pasar los dos del tope. Las filas que el mismo INSERT
-- ya metio se ven igual: un INSERT de varias filas cuenta cada una.
CREATE OR REPLACE FUNCTION vicino_guard.autor_supera_ritmo_de_mensajes(p_autor_id uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = '' AS $fn$
DECLARE
  c_por_minuto CONSTANT integer := 30;
  c_por_hora   CONSTANT integer := 300;
  v_sesion uuid := auth.uid();
  v_minuto integer;
  v_hora   integer;
BEGIN
  -- Solo responde por la propia cuenta. Escribir como otro lo rechaza la RLS
  -- despues del trigger (42501): asi el guardia no revela el ritmo ajeno ni
  -- deja tomar el candado de otro.
  IF v_sesion IS NULL OR p_autor_id IS DISTINCT FROM v_sesion THEN
    RETURN false;
  END IF;
  -- Un candado por autor hasta el fin de la transaccion: dos envios a la vez
  -- de la misma cuenta se cuentan uno detras de otro. En READ COMMITTED (el
  -- de PostgREST), la consulta de abajo ya ve el que se confirmo antes.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('chat:ritmo:' || p_autor_id::text, 0));
  -- Sin tope por arriba en created_at: el envio de otra transaccion que
  -- empezo un instante despues tambien cuenta.
  SELECT count(*) FILTER (WHERE m.created_at > pg_catalog.now() - interval '1 minute'),
         count(*)
    INTO v_minuto, v_hora
    FROM public.messages m
   WHERE m.autor_id = p_autor_id
     AND m.created_at > pg_catalog.now() - interval '1 hour';
  RETURN v_minuto >= c_por_minuto OR v_hora >= c_por_hora;
END;
$fn$;

-- El trigger corre con el rol de la peticion: authenticated necesita el
-- esquema (lo tiene desde 20260912100000) y el helper. anon no escribe
-- mensajes; sin EXECUTE, si algun dia pudiera, fallaria cerrado.
REVOKE ALL ON FUNCTION vicino_guard.autor_supera_ritmo_de_mensajes(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION vicino_guard.autor_supera_ritmo_de_mensajes(uuid) TO authenticated;

-- SECURITY INVOKER a proposito, como guard_message_block_insert
-- (20261206200000): dentro de un RPC DEFINER current_user es su dueno y el
-- RPC no pasa por el limite; desde la API current_user es el rol de la
-- peticion, y cambiar claims del JWT no lo cambia.
CREATE OR REPLACE FUNCTION public.guard_message_rate_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path = '' AS $fn$
BEGIN
  IF current_user IN ('anon', 'authenticated') THEN
    IF vicino_guard.autor_supera_ritmo_de_mensajes(NEW.autor_id) THEN
      -- PT429 llega por PostgREST como 429 y sendMessage muestra este texto.
      RAISE EXCEPTION 'Demasiados mensajes seguidos. Espera un momento e intenta de nuevo.'
        USING ERRCODE = 'PT429';
    END IF;
  END IF;
  RETURN NEW;
END;
$fn$;

-- Funcion interna de trigger, nunca RPC. PostgreSQL comprueba EXECUTE al crear
-- el trigger, no en cada disparo: revocarlo no rompe los mensajes.
REVOKE EXECUTE ON FUNCTION public.guard_message_rate_insert() FROM PUBLIC, anon, authenticated;

-- ab_ para que dispare justo despues del guardia de bloqueo (aa_; van por
-- nombre, y con bloqueo gana PT404) y antes de on_new_message, que sube los
-- no leidos y bloquea la fila del chat.
CREATE OR REPLACE TRIGGER ab_guard_message_rate_insert
  BEFORE INSERT ON public.messages FOR EACH ROW
  EXECUTE FUNCTION public.guard_message_rate_insert();

-- ---------------------------------------------------------------------------
-- Verificacion: si algo no cuadra, la migracion entera se revierte
-- ---------------------------------------------------------------------------
DO $verificacion$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
                  WHERE conrelid = 'public.messages'::regclass
                    AND conname = 'messages_texto_hasta_2000' AND contype = 'c') THEN
    RAISE EXCEPTION 'falta el tope de largo de messages.texto';
  END IF;
  IF to_regclass('public.idx_messages_autor_created_at') IS NULL THEN
    RAISE EXCEPTION 'falta el indice (autor_id, created_at) de messages';
  END IF;

  -- Guardia: trigger activo, INVOKER, sin EXECUTE como RPC.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger
                  WHERE tgrelid = 'public.messages'::regclass
                    AND tgname = 'ab_guard_message_rate_insert'
                    AND tgfoid = 'public.guard_message_rate_insert()'::regprocedure
                    AND tgenabled <> 'D') THEN
    RAISE EXCEPTION 'falta el limite de ritmo en messages';
  END IF;
  IF (SELECT prosecdef FROM pg_catalog.pg_proc
       WHERE oid = 'public.guard_message_rate_insert()'::regprocedure) THEN
    RAISE EXCEPTION 'el guardia de ritmo debe ser SECURITY INVOKER';
  END IF;
  IF has_function_privilege('anon', 'public.guard_message_rate_insert()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.guard_message_rate_insert()', 'EXECUTE') THEN
    RAISE EXCEPTION 'el guardia de ritmo quedo ejecutable como RPC';
  END IF;

  -- Helper: DEFINER y VOLATILE, lo llama authenticated y no anon, y su dueno
  -- ve todas las filas de messages (si no, el limite contaria de menos).
  IF NOT (SELECT prosecdef AND provolatile = 'v' FROM pg_catalog.pg_proc
           WHERE oid = 'vicino_guard.autor_supera_ritmo_de_mensajes(uuid)'::regprocedure) THEN
    RAISE EXCEPTION 'el helper de ritmo debe ser SECURITY DEFINER y VOLATILE';
  END IF;
  IF NOT (has_schema_privilege('authenticated', 'vicino_guard', 'USAGE')
          AND has_function_privilege('authenticated', 'vicino_guard.autor_supera_ritmo_de_mensajes(uuid)', 'EXECUTE')) THEN
    RAISE EXCEPTION 'authenticated no puede llamar al helper de ritmo: sus mensajes fallarian';
  END IF;
  IF has_function_privilege('anon', 'vicino_guard.autor_supera_ritmo_de_mensajes(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon puede llamar al helper de ritmo';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_roles r ON r.oid = p.proowner
      JOIN pg_catalog.pg_class c ON c.oid = 'public.messages'::regclass
     WHERE p.oid = 'vicino_guard.autor_supera_ritmo_de_mensajes(uuid)'::regprocedure
       AND NOT (has_table_privilege(p.proowner, c.oid, 'SELECT')
                AND (r.rolsuper OR r.rolbypassrls OR NOT c.relrowsecurity
                     OR (c.relowner = p.proowner AND NOT c.relforcerowsecurity)))) THEN
    RAISE EXCEPTION 'el dueno del helper de ritmo no ve todas las filas de messages';
  END IF;
END;
$verificacion$;
