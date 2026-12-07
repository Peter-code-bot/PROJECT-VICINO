-- Reversion de 20261206235517_el_cliente_no_crea_perfiles.sql
--
-- Devuelve a authenticated el INSERT de las 23 columnas de profiles y la
-- politica "Allow trigger insert profiles", tal como estaban (20260826171000,
-- 20260826250000 y 20260602000001).
-- OJO: con esto, una cuenta que se quede sin su fila vuelve a poder crearla por
-- PostgREST con el correo, el user_id, el @, el modo tienda y las fechas que
-- elija. Solo tiene sentido si algo que nadie vio insertaba en profiles con la
-- sesion de una persona; lo correcto es llevar ese algo a service_role o a un
-- RPC que valide, no reabrir esto.
--
-- Correr en el SQL Editor como postgres. No toca filas ni handle_new_user. Se
-- puede correr dos veces. Despues, si se quiere volver a aplicar la migracion
-- con scripts/apply-migration.mjs, hay que borrar su fila del ledger (la
-- herramienta se niega a reaplicar una version):
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261206235517';

BEGIN;

SET LOCAL lock_timeout = '5s';

GRANT INSERT (id, user_id, email, nombre, display_name, foto, bio, telefono,
              ubicacion, ubicacion_lat, ubicacion_lng, es_vendedor, seller_type,
              nombre_negocio, categoria_negocio, descripcion_negocio,
              metodos_pago_aceptados, fcm_token, has_seen_onboarding,
              last_seen_at, created_at, updated_at, username)
  ON public.profiles TO authenticated;

DROP POLICY IF EXISTS "Allow trigger insert profiles" ON public.profiles;
CREATE POLICY "Allow trigger insert profiles" ON public.profiles
  AS PERMISSIVE FOR INSERT TO authenticated
  WITH CHECK ((select auth.uid()) = id);

COMMIT;
