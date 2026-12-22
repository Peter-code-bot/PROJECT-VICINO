-- Reversión de 20261225000000_mi_perfil.sql.
-- Antes hay que publicar una web que no llame a mi_perfil: sin la función, la app no sabe quién entró ni en qué paso va.

BEGIN;

DO $antes$
BEGIN
  IF NOT has_column_privilege('authenticated', 'public.profiles', 'onboarding_revision', 'SELECT') THEN
    RAISE EXCEPTION 'la web anterior lee estas columnas de la tabla: primero se revierte 20261225000100';
  END IF;
END
$antes$;

DROP FUNCTION public.mi_perfil();
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261225000000';

COMMIT;
