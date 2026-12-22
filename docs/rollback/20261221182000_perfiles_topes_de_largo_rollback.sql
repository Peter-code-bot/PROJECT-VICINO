-- Reversion de 20261221182000_perfiles_topes_de_largo.sql
--
-- Quita de profiles los 12 topes de largo y devuelve handle_new_user al cuerpo
-- de 20260714000001, que copia el nombre y la foto del alta sin recortar. Los
-- perfiles no se tocan. OJO: la base deja de limitar el largo de estos textos;
-- vuelve a quedar solo la validacion de la app.
--
-- Reversion parcial, si solo estorba un tope: basta su DROP CONSTRAINT, y el
-- alta puede seguir recortando sin estorbar. Para moverlo (por ejemplo, bio de
-- 500 a 800) no hace falta revertir todo: una migracion nueva quita ese CHECK y
-- lo pone con el numero nuevo.
--
-- Si handle_new_user ya no es la de 20261221182000 (cuerpo, SECURITY DEFINER y
-- search_path), esta reversion se niega sin tocar nada: alguien la cambio
-- despues, y devolverle la version vieja borraria ese cambio.
--
-- Correr en el SQL Editor como postgres. Despues, si se quiere volver a aplicar
-- la migracion con scripts/apply-migration.mjs, hay que borrar su fila del
-- ledger (la herramienta se niega a reaplicar una version):
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261221182000';
BEGIN;

SET LOCAL lock_timeout = '5s';

DO $reversion$
DECLARE
  v_alta text;
  v_atributos boolean;
BEGIN
  SELECT md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g'))),
         p.prosecdef AND p.proconfig = ARRAY['search_path=public, pg_temp']
    INTO v_alta, v_atributos
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = to_regprocedure('public.handle_new_user()');
  -- 28a174dc... es el cuerpo de 20261221182000; 6a7e5187... el de
  -- 20260714000001, si la reversion ya corrio.
  IF v_alta IS NULL
     OR v_alta NOT IN ('28a174dc4196d2e31ffd410b821dec1b', '6a7e518775b74a6e07a7b46dd6dd247b')
     OR v_atributos IS NOT TRUE THEN
    RAISE EXCEPTION 'handle_new_user no es la de 20261221182000 (huella %; SECURITY DEFINER con search_path public, pg_temp: %): revisar quien la cambio antes de revertir.', coalesce(v_alta, 'no existe'), CASE WHEN v_atributos THEN 'si' ELSE 'no' END;
  END IF;
END;
$reversion$;

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_nombre_hasta_100,
  DROP CONSTRAINT IF EXISTS profiles_display_name_hasta_100,
  DROP CONSTRAINT IF EXISTS profiles_nombre_negocio_hasta_100,
  DROP CONSTRAINT IF EXISTS profiles_bio_hasta_500,
  DROP CONSTRAINT IF EXISTS profiles_descripcion_negocio_hasta_1000,
  DROP CONSTRAINT IF EXISTS profiles_metodos_pago_aceptados_hasta_500,
  DROP CONSTRAINT IF EXISTS profiles_ubicacion_hasta_200,
  DROP CONSTRAINT IF EXISTS profiles_telefono_hasta_30,
  DROP CONSTRAINT IF EXISTS profiles_categoria_negocio_hasta_50,
  DROP CONSTRAINT IF EXISTS profiles_seller_type_hasta_50,
  DROP CONSTRAINT IF EXISTS profiles_foto_hasta_2048,
  DROP CONSTRAINT IF EXISTS profiles_fcm_token_hasta_2048;

-- El cuerpo de 20260714000001, igual letra por letra.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.profiles (id, email, nombre, foto)
  VALUES (
    NEW.id,
    COALESCE(NEW.email, ''),
    COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.raw_user_meta_data->>'name', ''),
    COALESCE(NEW.raw_user_meta_data->>'avatar_url', '')
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

COMMIT;
