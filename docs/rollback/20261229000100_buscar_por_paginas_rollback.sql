-- Reversión de 20261229000100_buscar_por_paginas.sql.
-- Antes hay que publicar una web que busque sin la función: desde el 27-dic-2026 /buscar ya no tiene otro camino, y sin
-- ella dice que no pudo cargar los resultados. No toca las publicaciones.

BEGIN;

DROP FUNCTION public.buscar_publicaciones(text, text, text, numeric, numeric, uuid[], double precision, double precision, integer, text, integer, integer);
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261229000100';

NOTIFY pgrst, 'reload schema';

COMMIT;
