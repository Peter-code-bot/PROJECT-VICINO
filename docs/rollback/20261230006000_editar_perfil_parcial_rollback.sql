-- Reversion de 20261230006000_editar_perfil_parcial.sql.
--
-- ANTES DE CORRERLO, publicar una web que no la use: «Editar perfil» guarda con guardar_edicion_perfil y pregunta
-- tiene_confirmacion_visibilidad_vendedor, y aqui se van las dos. Cambiar la foto tambien pasa por la primera.
--
-- Que vuelve, cada cosa como la dejo la ultima migracion anterior:
--   update_profile_and_pause_products                 20261011120000. Apagar el modo vendedor pausa sus publicaciones; sus redes se quedan.
--   handle_new_user                                   20261221182000.
--   avatar_read                                       20261206234923.
--   set_username y consultar_usuarios_onboarding      20261010120000. Regresan de vicino_private a public, las mismas, sin cuota.
-- Que se quita: guardar_edicion_perfil, tiene_confirmacion_visibilidad_vendedor, el disparador validar_foto_perfil y las cuotas del
-- ID, que son cuentas de una hora. El esquema vicino_private se queda: es de 20261014054500.
-- Que NO se toca: ningun perfil ni publicacion, los topes de largo, ni el INSERT de clientes en profiles, que ya no lo tenian.
--
-- FRENO. Cada funcion tiene que ser la de esa migracion, o la que este archivo deja. Con otra hay una version posterior, y primero
-- se deshace esa.
--
-- Se corre a mano como postgres, entera; se puede repetir.
-- Prueba: scripts/test-editar-perfil-sql.ts

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v record;
  v_md5 text;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.tiene_confirmacion_visibilidad_vendedor()', '587ff383105effa881bedb817c37fe4f', NULL),
      ('public.update_profile_and_pause_products(uuid,text,text,text,text,boolean,text,text,text,text)', '048b62e1c44a0c79cbbe83bba71c9287', 'd91002467b1145218886fa0b667a7820'),
      ('public.guardar_edicion_perfil(jsonb)', 'efeb9a1a2428034ec0350ff8c1220222', NULL),
      ('public.handle_new_user()', '5c6e32a89162f81ac5bfb621a4b31af8', 'caa3f5026b3bdc7bb8e058494de46ce1'),
      ('vicino_private.validar_foto_perfil()', '32e568fbb198542c6d4e8d211c3fc49f', NULL),
      ('vicino_private.consumir_cuota_id_perfil(uuid,text,integer)', 'a29c40ba9dada77d84c947448e683819', NULL),
      ('public.set_username(text)', '2b84d0c3de0fd49238f9afb1d9d957e4', '61fe4ba21a4fe31a913c8544d337d1ed'),
      ('public.consultar_usuarios_onboarding(text,text[])', 'd0e91f3a7317e8b670c4550804f9be6a', 'a233bd7dc41a9b1b9ab601c684a840ab'),
      ('vicino_private.set_username(text)', '61fe4ba21a4fe31a913c8544d337d1ed', NULL),
      ('vicino_private.consultar_usuarios_onboarding(text,text[])', 'a233bd7dc41a9b1b9ab601c684a840ab', NULL)
    ) AS t (firma, puesta, anterior)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.firma));
    -- Sin funcion, solo vale donde la anterior tampoco estaba.
    IF v_md5 IS DISTINCT FROM v.puesta AND v_md5 IS DISTINCT FROM v.anterior THEN
      RAISE EXCEPTION 'FRENO: % no es la de 20261230006000 (md5 %). No se deshace nada.', v.firma, coalesce(v_md5, 'no esta');
    END IF;
  END LOOP;
  -- Las del ID van juntas: o las dos de siempre estan en vicino_private, o las dos ya regresaron a public.
  IF (SELECT count(*) FROM pg_catalog.pg_proc p
       WHERE p.oid IN (to_regprocedure('vicino_private.set_username(text)'), to_regprocedure('public.set_username(text)'))
         AND md5(replace(p.prosrc, chr(13), '')) = '61fe4ba21a4fe31a913c8544d337d1ed') <> 1
     OR (SELECT count(*) FROM pg_catalog.pg_proc p
          WHERE p.oid IN (to_regprocedure('vicino_private.consultar_usuarios_onboarding(text,text[])'),
                          to_regprocedure('public.consultar_usuarios_onboarding(text,text[])'))
            AND md5(replace(p.prosrc, chr(13), '')) = 'a233bd7dc41a9b1b9ab601c684a840ab') <> 1
     OR (to_regprocedure('vicino_private.set_username(text)') IS NULL)
        <> (to_regprocedure('vicino_private.consultar_usuarios_onboarding(text,text[])') IS NULL) THEN
    RAISE EXCEPTION 'FRENO: las funciones del ID estan a medias. No se deshace nada.';
  END IF;
END
$freno$;

-- Editar perfil.
DROP FUNCTION IF EXISTS public.guardar_edicion_perfil(jsonb);
DROP FUNCTION IF EXISTS public.tiene_confirmacion_visibilidad_vendedor();

CREATE OR REPLACE FUNCTION public.update_profile_and_pause_products(
  p_user_id uuid,p_nombre text,p_bio text DEFAULT NULL,p_foto text DEFAULT NULL,p_ubicacion text DEFAULT NULL,
  p_es_vendedor boolean DEFAULT NULL,p_seller_type text DEFAULT NULL,p_nombre_negocio text DEFAULT NULL,
  p_descripcion_negocio text DEFAULT NULL,p_metodos_pago_aceptados text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_user_id THEN RAISE EXCEPTION 'No autorizado' USING ERRCODE='42501'; END IF;
  -- Opting out remains possible even when a new document version is pending.
  IF p_es_vendedor IS TRUE THEN PERFORM public.exigir_confirmacion_legal(); END IF;
  RETURN public.update_profile_and_pause_products_internal(p_user_id,p_nombre,p_bio,p_foto,p_ubicacion,
    p_es_vendedor,p_seller_type,p_nombre_negocio,p_descripcion_negocio,p_metodos_pago_aceptados);
END;
$$;

-- Fotos y alta.
DROP TRIGGER IF EXISTS validar_foto_perfil ON public.profiles;
DROP FUNCTION IF EXISTS vicino_private.validar_foto_perfil();

DROP POLICY IF EXISTS avatar_read ON storage.objects;
CREATE POLICY "avatar_read"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  -- El nombre del registro, de Google o de Apple llega sin tope: se recorta al
  -- de profiles_nombre_hasta_100 para que el alta nunca falle por largo. Una
  -- URL recortada ya no sirve: si la foto pasa de profiles_foto_hasta_2048, el
  -- perfil nace sin foto, como cuando no la trae.
  INSERT INTO public.profiles (id, email, nombre, foto)
  VALUES (
    NEW.id,
    COALESCE(NEW.email, ''),
    left(COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.raw_user_meta_data->>'name', ''), 100),
    CASE WHEN char_length(NEW.raw_user_meta_data->>'avatar_url') <= 2048
         THEN NEW.raw_user_meta_data->>'avatar_url' ELSE '' END
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- El ID publico. Las de siempre estan en vicino_private: se quitan las de paso y regresan a su lugar, con los permisos que tenian.
DO $id$
BEGIN
  IF to_regprocedure('vicino_private.set_username(text)') IS NOT NULL THEN
    DROP FUNCTION public.set_username(text);
    DROP FUNCTION public.consultar_usuarios_onboarding(text, text[]);
    ALTER FUNCTION vicino_private.set_username(text) SET SCHEMA public;
    ALTER FUNCTION vicino_private.consultar_usuarios_onboarding(text, text[]) SET SCHEMA public;
  END IF;
END
$id$;
REVOKE ALL ON FUNCTION public.set_username(text), public.consultar_usuarios_onboarding(text, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_username(text), public.consultar_usuarios_onboarding(text, text[]) TO authenticated, service_role;

DROP FUNCTION IF EXISTS vicino_private.consumir_cuota_id_perfil(uuid, text, integer);
DROP TABLE IF EXISTS vicino_private.cuotas_id_perfil;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261230006000';

COMMIT;

NOTIFY pgrst, 'reload schema';
