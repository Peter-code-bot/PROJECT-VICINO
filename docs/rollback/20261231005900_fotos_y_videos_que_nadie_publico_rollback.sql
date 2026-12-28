-- Revierte 20261231005900_fotos_y_videos_que_nadie_publico.sql: se van las dos funciones de lectura. No hay datos que devolver.
-- Se puede repetir.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS limpieza_privada.cuenta_de_medios_sin_publicar();
DROP FUNCTION IF EXISTS limpieza_privada.medios_sin_publicar(interval);

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231005900';

COMMIT;
