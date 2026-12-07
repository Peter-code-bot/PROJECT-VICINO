-- Chat: el bloqueo frena los mensajes y el cliente solo escribe lo suyo.
--
-- Cierra cuatro huecos del informe del 6-dic-2026. Se reproducen en
-- scripts/test-chat-bloqueo-y-permisos-sql.ts; contra produccion se miden con
-- scripts/sql/auditar-permisos-chat-produccion.sql (solo lectura).
--
--   1. Un bloqueo no frenaba mensajes en un chat que ya existia. La policy de
--      INSERT de messages no mira user_blocks: el bloqueado seguia escribiendo,
--      al otro le subian los no leidos, el chat le reaparecia y el push llevaba
--      el texto. Ahora un trigger BEFORE INSERT lo rechaza en los dos sentidos
--      cuando el mensaje entra por la API (anon, authenticated, service_role).
--      Los RPC SECURITY DEFINER conservan su propia regla: casi todos rechazan
--      con bloqueo, y confirmar_venta deja cerrar a proposito una venta que ya
--      estaba pendiente (20260925010000).
--   2. authenticated conservaba el INSERT de tabla en chats. Un INSERT directo
--      por PostgREST fijaba contadores, fechas, producto y el estado del otro
--      lado, y se saltaba los controles de get_or_create_chat. Ningun codigo de
--      apps/web inserta chats: todo pasa por RPC SECURITY DEFINER.
--   3. messages conservaba los privilegios de tabla por defecto: en un INSERT
--      se podian fijar created_at, leido_por_*, is_hidden, publicacion_id...
--      created_at alimenta el ranking de vendedores y las metricas. Ahora el
--      cliente solo escribe chat_id, autor_id, texto y attachments (y las dos
--      columnas de metricas cuando existen), lo mismo que manda sendMessage.
--   4. authenticated podia actualizar chats.updated_at, que ordena la bandeja
--      de los DOS participantes, y el guardia de estado personal no lo cubria.
--      Solo lo mueven los triggers de mensajes nuevos.
--
-- De paso se quitan a anon y authenticated los privilegios de escritura que
-- ningun cliente usa en estas dos tablas (UPDATE y DELETE de messages, DELETE
-- de chats, TRUNCATE, REFERENCES, TRIGGER). SELECT no cambia. MAINTAIN
-- (PostgreSQL 17) tampoco: no escribe datos y PostgREST no lo expone.
--
-- Sin BEGIN/COMMIT propio: scripts/apply-migration.mjs envuelve el archivo y
-- su fila del ledger en una sola transaccion. Idempotente.
-- Reversion: docs/rollback/20261206200000_chat_bloqueo_y_permisos_rollback.sql

-- ---------------------------------------------------------------------------
-- 1. Bloqueo: ningun mensaje nuevo por la API entre dos cuentas bloqueadas
-- ---------------------------------------------------------------------------
-- La busqueda va en un helper DEFINER porque el bloqueado no ve la fila de
-- user_blocks que lo bloquea. vicino_guard no esta expuesto por PostgREST
-- (supabase/config.toml), asi que el helper no es un RPC.
CREATE OR REPLACE FUNCTION vicino_guard.mensaje_entre_bloqueados(p_chat_id uuid, p_autor_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = '' AS $fn$
DECLARE
  v_sesion uuid := auth.uid();
  v_otro uuid;
BEGIN
  -- Con sesion de usuario solo responde por el propio autor. Escribir como
  -- otro lo rechaza la RLS despues del trigger; asi el guardia no revela
  -- bloqueos ajenos (PT404 frente a 42501).
  IF v_sesion IS NOT NULL AND p_autor_id IS DISTINCT FROM v_sesion THEN
    RETURN false;
  END IF;
  SELECT CASE WHEN p_autor_id = c.comprador_id THEN c.vendedor_id
              WHEN p_autor_id = c.vendedor_id THEN c.comprador_id END
    INTO v_otro
    FROM public.chats c
   WHERE c.id = p_chat_id;
  -- Chat que no existe (lo rechaza la FK) o autor ajeno (la RLS): sin bloqueo.
  RETURN v_otro IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.user_blocks b
     WHERE (b.blocker_id = p_autor_id AND b.blocked_id = v_otro)
        OR (b.blocker_id = v_otro AND b.blocked_id = p_autor_id));
END;
$fn$;

-- El trigger corre con el rol de la peticion: authenticated y service_role
-- necesitan el esquema y el helper. anon no escribe mensajes.
REVOKE ALL ON FUNCTION vicino_guard.mensaje_entre_bloqueados(uuid, uuid) FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA vicino_guard TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION vicino_guard.mensaje_entre_bloqueados(uuid, uuid) TO authenticated, service_role;

-- SECURITY INVOKER a proposito, como guard_purchase_intent_metadata
-- (20261023010000): dentro de un RPC DEFINER current_user es su dueno y el
-- RPC aplica su propia regla; desde la API current_user es el rol de la
-- peticion, y cambiar claims del JWT no lo cambia.
CREATE OR REPLACE FUNCTION public.guard_message_block_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path = '' AS $fn$
BEGIN
  IF current_user IN ('anon', 'authenticated', 'service_role') THEN
    IF vicino_guard.mensaje_entre_bloqueados(NEW.chat_id, NEW.autor_id) THEN
      -- PT404 llega por PostgREST como 404 y sendMessage muestra este texto.
      RAISE EXCEPTION 'Esta conversación ya no está disponible.' USING ERRCODE = 'PT404';
    END IF;
  END IF;
  RETURN NEW;
END;
$fn$;

-- Funcion interna de trigger, nunca RPC. PostgreSQL comprueba EXECUTE al crear
-- el trigger, no en cada disparo: revocarlo no rompe los mensajes.
REVOKE EXECUTE ON FUNCTION public.guard_message_block_insert() FROM PUBLIC, anon, authenticated;

-- aa_ para que dispare antes que los demas BEFORE INSERT (van por nombre):
-- on_new_message ya sube no leidos y mueve updated_at. Ninguno de ellos
-- cambia chat_id ni autor_id.
CREATE OR REPLACE TRIGGER aa_guard_message_block_insert
  BEFORE INSERT ON public.messages FOR EACH ROW
  EXECUTE FUNCTION public.guard_message_block_insert();

-- ---------------------------------------------------------------------------
-- 2 y 4. chats: sin INSERT directo y sin tocar updated_at
--    REVOKE de tabla tambien borra los grants por columna del mismo privilegio
--    (asi lo define PostgreSQL); por eso el UPDATE se vuelve a dar abajo,
--    columna por columna, sin updated_at.
-- ---------------------------------------------------------------------------
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON public.chats FROM PUBLIC, anon, authenticated;
GRANT UPDATE (
  no_leidos_comprador,
  no_leidos_vendedor,
  oculto_para_comprador,
  oculto_para_vendedor,
  deleted_at_comprador,
  deleted_at_vendedor
) ON public.chats TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. messages: el cliente solo escribe lo que manda sendMessage
-- ---------------------------------------------------------------------------
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON public.messages FROM PUBLIC, anon, authenticated;
GRANT INSERT (chat_id, autor_id, texto, attachments) ON public.messages TO authenticated;

DO $metricas$
BEGIN
  -- 20261202120000 agrega dos columnas que sendMessage tambien manda. Si ya
  -- esta aplicada, el REVOKE de arriba le borro el grant y aqui se devuelve;
  -- si llega despues, ella misma lo da.
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'messages'
         AND column_name IN ('metricas_contexto_id', 'metricas_respuesta_a')) = 2 THEN
    GRANT INSERT (metricas_contexto_id, metricas_respuesta_a) ON public.messages TO authenticated;
  END IF;
END;
$metricas$;

-- ---------------------------------------------------------------------------
-- Verificacion pareada: lo cerrado queda cerrado y lo que el cliente usa
-- sigue abierto, con conjuntos exactos. Si algo no cuadra, la migracion
-- entera se revierte.
-- ---------------------------------------------------------------------------
DO $verificacion$
DECLARE
  v_rol text;
  v_tiene text[];
  v_espera text[];
BEGIN
  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_any_column_privilege(v_rol, 'public.chats', 'INSERT')
       OR has_table_privilege(v_rol, 'public.chats', 'DELETE')
       OR has_table_privilege(v_rol, 'public.chats', 'TRUNCATE')
       OR has_any_column_privilege(v_rol, 'public.chats', 'REFERENCES')
       OR has_table_privilege(v_rol, 'public.chats', 'TRIGGER')
       OR has_any_column_privilege(v_rol, 'public.messages', 'UPDATE')
       OR has_table_privilege(v_rol, 'public.messages', 'DELETE')
       OR has_table_privilege(v_rol, 'public.messages', 'TRUNCATE')
       OR has_any_column_privilege(v_rol, 'public.messages', 'REFERENCES')
       OR has_table_privilege(v_rol, 'public.messages', 'TRIGGER') THEN
      RAISE EXCEPTION '% conserva escritura que el cliente no usa en chats o messages', v_rol;
    END IF;
  END LOOP;
  IF has_any_column_privilege('anon', 'public.chats', 'UPDATE')
     OR has_any_column_privilege('anon', 'public.messages', 'INSERT') THEN
    RAISE EXCEPTION 'anon conserva escritura en chats o messages';
  END IF;
  IF NOT (has_any_column_privilege('authenticated', 'public.chats', 'SELECT')
          AND has_any_column_privilege('authenticated', 'public.messages', 'SELECT')) THEN
    RAISE EXCEPTION 'el cliente perdio la lectura del chat';
  END IF;

  -- chats: authenticated solo actualiza su estado personal.
  SELECT coalesce(array_agg(a.attname::text ORDER BY a.attname::text COLLATE "C"), '{}')
    INTO v_tiene
    FROM pg_catalog.pg_attribute a
   WHERE a.attrelid = 'public.chats'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND has_column_privilege('authenticated', a.attrelid, a.attnum, 'UPDATE');
  IF v_tiene IS DISTINCT FROM ARRAY['deleted_at_comprador', 'deleted_at_vendedor',
                                    'no_leidos_comprador', 'no_leidos_vendedor',
                                    'oculto_para_comprador', 'oculto_para_vendedor'] THEN
    RAISE EXCEPTION 'chats: authenticated puede UPDATE en %; se esperaba solo su estado personal', v_tiene;
  END IF;

  -- messages: authenticated escribe exactamente lo que manda sendMessage.
  SELECT coalesce(array_agg(a.attname::text ORDER BY a.attname::text COLLATE "C"), '{}')
    INTO v_tiene
    FROM pg_catalog.pg_attribute a
   WHERE a.attrelid = 'public.messages'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND has_column_privilege('authenticated', a.attrelid, a.attnum, 'INSERT');
  SELECT coalesce(array_agg(a.attname::text ORDER BY a.attname::text COLLATE "C"), '{}')
    INTO v_espera
    FROM pg_catalog.pg_attribute a
   WHERE a.attrelid = 'public.messages'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND a.attname IN ('chat_id', 'autor_id', 'texto', 'attachments',
                       'metricas_contexto_id', 'metricas_respuesta_a');
  IF v_tiene IS DISTINCT FROM v_espera THEN
    RAISE EXCEPTION 'messages: authenticated puede INSERT en %; se esperaba %', v_tiene, v_espera;
  END IF;

  -- Guardia de bloqueo: trigger activo, INVOKER, sin EXECUTE como RPC.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger
                  WHERE tgrelid = 'public.messages'::regclass
                    AND tgname = 'aa_guard_message_block_insert'
                    AND tgfoid = 'public.guard_message_block_insert()'::regprocedure
                    AND tgenabled <> 'D') THEN
    RAISE EXCEPTION 'falta el guardia de bloqueo en messages';
  END IF;
  IF (SELECT prosecdef FROM pg_catalog.pg_proc
       WHERE oid = 'public.guard_message_block_insert()'::regprocedure) THEN
    RAISE EXCEPTION 'el guardia de bloqueo debe ser SECURITY INVOKER';
  END IF;
  IF has_function_privilege('anon', 'public.guard_message_block_insert()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.guard_message_block_insert()', 'EXECUTE') THEN
    RAISE EXCEPTION 'el guardia de bloqueo quedo ejecutable como RPC';
  END IF;

  -- Helper: DEFINER, lo pueden llamar los roles que escriben mensajes y ve
  -- todas las filas de chats y user_blocks (si no, el bloqueo fallaria
  -- abierto en un sentido).
  IF NOT (SELECT prosecdef FROM pg_catalog.pg_proc
           WHERE oid = 'vicino_guard.mensaje_entre_bloqueados(uuid, uuid)'::regprocedure) THEN
    RAISE EXCEPTION 'el helper de bloqueo debe ser SECURITY DEFINER';
  END IF;
  FOREACH v_rol IN ARRAY ARRAY['authenticated', 'service_role'] LOOP
    IF NOT (has_schema_privilege(v_rol, 'vicino_guard', 'USAGE')
            AND has_function_privilege(v_rol, 'vicino_guard.mensaje_entre_bloqueados(uuid, uuid)', 'EXECUTE')) THEN
      RAISE EXCEPTION '% no puede llamar al helper de bloqueo: sus mensajes fallarian', v_rol;
    END IF;
  END LOOP;
  IF has_function_privilege('anon', 'vicino_guard.mensaje_entre_bloqueados(uuid, uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon puede llamar al helper de bloqueo';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_roles r ON r.oid = p.proowner
      CROSS JOIN (VALUES ('public.chats'::regclass), ('public.user_blocks'::regclass)) t(tabla)
      JOIN pg_catalog.pg_class c ON c.oid = t.tabla
     WHERE p.oid = 'vicino_guard.mensaje_entre_bloqueados(uuid, uuid)'::regprocedure
       AND NOT (has_table_privilege(p.proowner, c.oid, 'SELECT')
                AND (r.rolsuper OR r.rolbypassrls OR NOT c.relrowsecurity
                     OR (c.relowner = p.proowner AND NOT c.relforcerowsecurity)))) THEN
    RAISE EXCEPTION 'el dueno del helper de bloqueo no ve todas las filas de chats o user_blocks';
  END IF;
END;
$verificacion$;
