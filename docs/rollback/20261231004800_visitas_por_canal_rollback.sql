-- Reversion de 20261231004800_visitas_por_canal.sql.
-- Quita los totales por canal y sus dos funciones: lo contado por canal se pierde; vistas_count se queda.
-- Antes: regresar la web a la version anterior y, si se aplico, la reversion de 20261231004900. Con la web nueva y sin esto,
-- las visitas no se cuentan y Estadisticas dice que no pudo cargarlas.
-- Se corre a mano como postgres, entera; se puede repetir.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.mis_visitas_por_canal(date);
DROP FUNCTION IF EXISTS public.contar_visita(uuid, uuid, text);
DROP TABLE IF EXISTS public.visitas_por_canal;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231004800';

COMMIT;
