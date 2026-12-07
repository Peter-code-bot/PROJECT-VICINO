-- Reversion de 20261206200000_chat_bloqueo_y_permisos.sql
--
-- Devuelve el chat al estado anterior: quita el guardia de bloqueo y su helper,
-- y vuelve a dar a anon y authenticated la escritura que tenian en chats y
-- messages. OJO: esto reabre los cuatro huecos (mensajes con bloqueo, INSERT
-- directo en chats, columnas forjables en messages y chats.updated_at).
--
-- Antes de aplicar la migracion conviene guardar la salida de
-- scripts/sql/auditar-permisos-chat-produccion.sql. Lo de abajo restaura lo
-- que dejan las migraciones (20260827110000, 20260912100000 y 20260925010000
-- sobre los privilegios por defecto de Supabase). Si las filas 5 (USAGE de
-- vicino_guard) u 11 (ACL de tabla) de esa salida decian otra cosa, se
-- restaura lo que decian ellas. TRUNCATE no se devuelve: produccion no lo tenia.
--
-- Reversion parcial, si solo falla una pieza:
--   * El bloqueo frena algo que no debia: solo las tres primeras sentencias.
--   * A sendMessage le falta una columna nueva: no revertir;
--     GRANT INSERT (<col>) ON public.messages TO authenticated;
--
-- Correr en el SQL Editor como postgres. Despues, si se quiere volver a aplicar
-- la migracion con scripts/apply-migration.mjs, hay que borrar su fila del
-- ledger (la herramienta se niega a reaplicar una version):
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261206200000';
BEGIN;

DROP TRIGGER IF EXISTS aa_guard_message_block_insert ON public.messages;
DROP FUNCTION IF EXISTS public.guard_message_block_insert();
DROP FUNCTION IF EXISTS vicino_guard.mensaje_entre_bloqueados(uuid, uuid);
-- 20260912100000 solo dio USAGE de vicino_guard a anon y authenticated.
REVOKE USAGE ON SCHEMA vicino_guard FROM service_role;

-- chats: authenticated tenia INSERT y DELETE de tabla, y UPDATE por columna
-- con updated_at; anon solo lectura (20260827110000 le quito la escritura).
GRANT INSERT, DELETE, REFERENCES, TRIGGER ON public.chats TO authenticated;
GRANT REFERENCES, TRIGGER ON public.chats TO anon;
GRANT UPDATE (updated_at) ON public.chats TO authenticated;

-- messages: los privilegios de tabla por defecto de Supabase. Los grants por
-- columna de la migracion se quitan para dejar el ACL como estaba; los de
-- metricas (20261202120000) ya existian antes y se quedan.
REVOKE INSERT (chat_id, autor_id, texto, attachments) ON public.messages FROM authenticated;
GRANT INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON public.messages TO anon, authenticated;

COMMIT;
