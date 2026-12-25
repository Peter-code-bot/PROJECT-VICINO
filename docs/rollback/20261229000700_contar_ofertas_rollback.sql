-- Reversión de 20261229000700_contar_ofertas.sql.
-- Antes, la de 20261229000800. La web que la usa sigue abriendo la solicitud sin ella, pero deja de decir cuántas ofertas
-- tiene.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.contar_ofertas(uuid);
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261229000700';
NOTIFY pgrst, 'reload schema';

COMMIT;
