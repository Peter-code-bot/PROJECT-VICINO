-- Revierte 20261231005650_citas_con_una_sola_regla_para_cambiarlas.sql. La regla que se quitó decía lo mismo que la que queda, así
-- que no hay nada que devolver: comprueba que la de sus dos personas siga y quita la anotación. Se puede repetir.

BEGIN;

DO $freno$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies p
                  WHERE p.schemaname = 'public' AND p.tablename = 'appointments' AND p.policyname = 'Participants can update' AND p.cmd = 'UPDATE') THEN
    RAISE EXCEPTION 'citas: falta la regla de sus dos personas. No se revierte nada.';
  END IF;
END
$freno$;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231005650';

COMMIT;
