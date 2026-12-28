-- Reversion de 20261231004900_las_visitas_las_cuenta_el_servidor.sql.
-- La web anterior vuelve a contar las visitas por si misma. Va antes que la de 20261231004800.
-- Se corre a mano como postgres, entera; se puede repetir.

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT EXECUTE ON FUNCTION public.increment_product_view(uuid) TO anon, authenticated, service_role;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231004900';

COMMIT;
