-- Reversión de 20261229000100_buscar_por_paginas.sql.
-- No hay que publicar nada antes ni después: sin la función, la web vuelve sola a buscar como antes.
-- No toca las publicaciones.

BEGIN;

DROP FUNCTION public.buscar_publicaciones(text, text, text, numeric, numeric, uuid[], double precision, double precision, integer, text, integer, integer);
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261229000100';

NOTIFY pgrst, 'reload schema';

COMMIT;
