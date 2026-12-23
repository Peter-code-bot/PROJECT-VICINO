-- Reversión de 20261227001200_coordenadas_solo_lectura.sql.
-- El disparador no se puede quitar sin ser dueño de la tabla (supabase_admin): se deja sin efecto cambiando su función.
-- Aplicar otra vez la migración lo activa. Se puede correr dos veces.

BEGIN;

CREATE OR REPLACE FUNCTION vicino_guard.coordenadas_solo_lectura()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  RETURN NULL;
END;
$function$;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261227001200';

COMMIT;
