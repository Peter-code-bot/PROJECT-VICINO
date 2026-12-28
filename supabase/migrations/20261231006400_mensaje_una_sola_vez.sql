-- Un mensaje del chat se guarda una sola vez, aunque se mande de nuevo.
--
-- Quien escribe pone a cada mensaje una clave y la repite en cada intento. messages ya tiene la columna y su índice único, por
-- autor y clave (20260912300000): el segundo intento contesta 23505 y no guarda nada.
--
--   1. authenticated puede escribir clave_idempotencia, y nada más que eso. Leerla ya puede (20261223235900).
--   2. La regla para mandar mensajes deja de pedir que la clave venga vacía. Lo demás de la regla queda igual: cada quien manda a
--      su nombre, en sus chats, con la cuenta activa y solo texto normal.
--
-- La clave vale solo entre los mensajes de quien la pone: el índice empieza por autor_id y la regla pide que sea quien manda.
-- La misma clave de otra persona no choca, no contesta nada y no toca su mensaje. «Quiere comprar» solo nace en su función.
--
-- ORDEN CON LA WEB: da igual. La de antes no manda la clave; la nueva, si le falta este permiso, manda el mensaje sin ella.
--
-- FRENO. La regla tiene que ser la revisada, o esta; el índice, único y por autor; y la columna, poderse leer.
--
-- Requiere 20261231002600, que dejó la regla escrita como aquí se revisa. Para deshacer aquella, primero se deshace esta.
--
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica. Se puede repetir.
-- Reversión: docs/rollback/20261231006400_mensaje_una_sola_vez_rollback.sql.
-- Prueba: scripts/test-mensaje-una-sola-vez-sql.ts.

SET LOCAL lock_timeout = '5s';

DO $mensajes$
DECLARE
  v_ruta  text := current_setting('search_path');
  v_antes text := $$((( SELECT auth.uid() AS uid) = autor_id) AND (NOT vicino_guard.cuenta_suspendida()) AND (EXISTS ( SELECT 1 FROM chats c WHERE ((c.id = messages.chat_id) AND ((( SELECT auth.uid() AS uid) = c.comprador_id) OR (( SELECT auth.uid() AS uid) = c.vendedor_id))))) AND (clave_idempotencia IS NULL) AND (message_type = 'user_text'::text) AND (sale_confirmation_id IS NULL) AND (intent_status IS NULL) AND (intent_snapshot IS NULL))$$;
  v_nueva text := replace(v_antes, ' AND (clave_idempotencia IS NULL)', '');
  v_viva  text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
     WHERE i.indrelid = 'public.messages'::regclass AND i.indisunique AND i.indisvalid AND i.indnkeyatts = 2
       AND pg_get_indexdef(i.indexrelid, 1, true) = 'autor_id' AND pg_get_indexdef(i.indexrelid, 2, true) = 'clave_idempotencia'
  ) THEN
    RAISE EXCEPTION 'mensajes: falta el índice único por autor y clave. No se cambia nada.';
  END IF;
  IF NOT has_column_privilege('authenticated', 'public.messages', 'clave_idempotencia', 'SELECT') THEN
    RAISE EXCEPTION 'mensajes: authenticated no puede leer clave_idempotencia. No se cambia nada.';
  END IF;

  -- pg_get_expr escribe los nombres según la ruta: con esta salen como arriba.
  PERFORM set_config('search_path', 'public, pg_temp', true);
  SELECT regexp_replace(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '\s+', ' ', 'g') INTO v_viva
    FROM pg_catalog.pg_policy p
   WHERE p.polrelid = 'public.messages'::regclass AND p.polname = 'Participants can send messages' AND p.polcmd = 'a';
  IF v_viva IS NULL OR (v_viva <> v_antes AND v_viva <> v_nueva) THEN
    RAISE EXCEPTION 'mensajes: la regla para mandar no es la revisada. No se cambia nada.';
  END IF;

  ALTER POLICY "Participants can send messages" ON public.messages WITH CHECK (
    (SELECT auth.uid()) = autor_id
    AND NOT vicino_guard.cuenta_suspendida()
    AND EXISTS (SELECT 1 FROM public.chats c WHERE c.id = messages.chat_id
      AND ((SELECT auth.uid()) = c.comprador_id OR (SELECT auth.uid()) = c.vendedor_id))
    AND message_type = 'user_text' AND sale_confirmation_id IS NULL
    AND intent_status IS NULL AND intent_snapshot IS NULL
  );
  SELECT regexp_replace(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '\s+', ' ', 'g') INTO v_viva
    FROM pg_catalog.pg_policy p
   WHERE p.polrelid = 'public.messages'::regclass AND p.polname = 'Participants can send messages';
  IF v_viva IS DISTINCT FROM v_nueva THEN
    RAISE EXCEPTION 'mensajes: la regla no quedó como se esperaba: %', v_viva;
  END IF;
  PERFORM set_config('search_path', v_ruta, true);
END
$mensajes$;

GRANT INSERT (clave_idempotencia) ON public.messages TO authenticated;

COMMENT ON COLUMN public.messages.clave_idempotencia IS
  'Repetir la misma operación no duplica el mensaje. Única por autor. En un mensaje normal la pone quien lo escribe, la misma en cada intento; en «quiere comprar», iniciar_conversacion. NULL si se mandó sin ella.';
