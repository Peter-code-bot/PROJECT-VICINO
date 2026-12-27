-- Integración de edición parcial del perfil después de los topes de longitud,
-- la eliminación del INSERT de clientes y las políticas de avatares.
-- Staging recibió una versión preliminar (20261201031713). Este archivo también
-- actualiza ese estado, conservando las cuotas y los RPC internos existentes.
SET LOCAL lock_timeout = '5s';

-- Si staging no recibió 20261221182000, aplicar primero esa migración con
-- su precondición de alta reconciliada. No se sustituye un antecedente
-- pendiente ni se permite un despliegue con solo parte de sus topes.
DO $topes_previos$
DECLARE
  v_faltan text;
BEGIN
  SELECT string_agg(nombre, ', ' ORDER BY nombre) INTO v_faltan
  FROM unnest(ARRAY[
    'profiles_nombre_hasta_100', 'profiles_display_name_hasta_100',
    'profiles_nombre_negocio_hasta_100', 'profiles_bio_hasta_500',
    'profiles_descripcion_negocio_hasta_1000', 'profiles_metodos_pago_aceptados_hasta_500',
    'profiles_ubicacion_hasta_200', 'profiles_telefono_hasta_30',
    'profiles_categoria_negocio_hasta_50', 'profiles_seller_type_hasta_50',
    'profiles_foto_hasta_2048', 'profiles_fcm_token_hasta_2048'
  ]) AS nombres(nombre)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.profiles'::regclass AND conname = nombre AND contype = 'c'
  );
  IF v_faltan IS NOT NULL THEN
    RAISE EXCEPTION 'Faltan topes de 20261221182000 en profiles: %', v_faltan;
  END IF;
  IF has_any_column_privilege('anon', 'public.profiles', 'INSERT')
    OR has_any_column_privilege('authenticated', 'public.profiles', 'INSERT') THEN
    RAISE EXCEPTION 'Falta retirar el INSERT de clientes en profiles (20261214014119)';
  END IF;
END;
$topes_previos$;

-- El alta de Auth y las semillas administrativas crean el perfil. Los clientes
-- no pueden marcar Modo Vendedor al insertar una fila.
REVOKE INSERT (es_vendedor) ON public.profiles FROM PUBLIC, anon, authenticated;

-- Solo el titular puede consultar si tiene una confirmación vigente sin exponer
-- su fecha o versión mediante las columnas públicas de profiles.
CREATE OR REPLACE FUNCTION public.tiene_confirmacion_visibilidad_vendedor()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE((
    SELECT seller_visibility_confirmed_at IS NOT NULL AND seller_visibility_version = 'vendedor-v1'
    FROM public.profiles
    WHERE id = (SELECT auth.uid())
  ), false);
$$;

REVOKE ALL ON FUNCTION public.tiene_confirmacion_visibilidad_vendedor() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tiene_confirmacion_visibilidad_vendedor() TO authenticated;

-- También limpia las redes al apagar el modo desde un cliente anterior. Se
-- conserva la firma y la autorización del RPC histórico, que retiene el bloqueo
-- del perfil hasta después de pausar las publicaciones y quitar los enlaces.
CREATE OR REPLACE FUNCTION public.update_profile_and_pause_products(
  p_user_id uuid, p_nombre text, p_bio text DEFAULT NULL, p_foto text DEFAULT NULL,
  p_ubicacion text DEFAULT NULL, p_es_vendedor boolean DEFAULT NULL,
  p_seller_type text DEFAULT NULL, p_nombre_negocio text DEFAULT NULL,
  p_descripcion_negocio text DEFAULT NULL, p_metodos_pago_aceptados text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_resultado jsonb;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;
  -- Darse de baja sigue siendo posible con documentos legales pendientes.
  IF p_es_vendedor IS TRUE THEN
    PERFORM public.exigir_confirmacion_legal();
  END IF;

  v_resultado := public.update_profile_and_pause_products_internal(
    p_user_id, p_nombre, p_bio, p_foto, p_ubicacion, p_es_vendedor,
    p_seller_type, p_nombre_negocio, p_descripcion_negocio, p_metodos_pago_aceptados
  );

  IF p_es_vendedor IS FALSE THEN
    PERFORM public.guardar_enlaces_negocio('{
      "instagram_usuario": null, "whatsapp_numero": null,
      "google_maps_url": null, "google_resenas_url": null,
      "facebook_ruta": null, "facebook_messenger": false,
      "tiktok_usuario": null, "youtube_ruta": null, "x_usuario": null,
      "linkedin_ruta": null, "threads_usuario": null, "pinterest_usuario": null, "telegram_usuario": null
    }'::jsonb);
  END IF;

  RETURN v_resultado;
END;
$$;

-- El RPC histórico recibe una instantánea completa. Se combina el parche bajo
-- un bloqueo de fila para que dos ediciones independientes no se sobrescriban.
CREATE OR REPLACE FUNCTION public.guardar_edicion_perfil(p_cambios jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_perfil public.profiles%ROWTYPE;
  v_clave text;
  v_valor jsonb;
  v_limite integer;
  v_cambios_vendedor boolean;
  v_vendedor boolean;
  v_tipo text;
  v_nombre_negocio text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesión.' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_cambios) IS DISTINCT FROM 'object' OR p_cambios = '{}'::jsonb THEN
    RAISE EXCEPTION 'No pudimos leer los cambios de tu perfil.' USING ERRCODE = '22023';
  END IF;

  FOR v_clave, v_valor IN SELECT key, value FROM jsonb_each(p_cambios) LOOP
    CASE v_clave
      WHEN 'es_vendedor' THEN
        IF jsonb_typeof(v_valor) <> 'boolean' THEN
          RAISE EXCEPTION 'Indica si quieres activar Modo Vendedor.' USING ERRCODE = '22023';
        END IF;
      WHEN 'seller_type' THEN
        IF (p_cambios ->> v_clave IS NULL) OR (p_cambios ->> v_clave NOT IN ('casual', 'business')) THEN
          RAISE EXCEPTION 'Elige Casual o Negocio.' USING ERRCODE = '22023';
        END IF;
      ELSE
        v_limite := CASE v_clave
          WHEN 'nombre' THEN 100
          WHEN 'bio' THEN 500
          WHEN 'foto' THEN 500
          WHEN 'ubicacion' THEN 200
          WHEN 'nombre_negocio' THEN 100
          WHEN 'descripcion_negocio' THEN 1000
          WHEN 'metodos_pago_aceptados' THEN 500
        END;
        IF v_limite IS NULL OR jsonb_typeof(v_valor) NOT IN ('string', 'null')
           OR char_length(p_cambios ->> v_clave) > v_limite THEN
          RAISE EXCEPTION 'Revisa el formato de los datos de tu perfil.' USING ERRCODE = '22023';
        END IF;
        IF v_clave = 'nombre' AND NULLIF(btrim(p_cambios ->> v_clave), '') IS NULL THEN
          RAISE EXCEPTION 'El nombre es obligatorio.' USING ERRCODE = '22023';
        END IF;
    END CASE;
  END LOOP;

  SELECT * INTO v_perfil FROM public.profiles WHERE id = v_uid FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No se encontró tu perfil.' USING ERRCODE = 'P0002';
  END IF;

  v_cambios_vendedor := p_cambios ?| ARRAY[
    'es_vendedor', 'seller_type', 'nombre_negocio', 'descripcion_negocio', 'metodos_pago_aceptados'
  ];

  IF v_cambios_vendedor THEN
    v_vendedor := COALESCE((p_cambios ->> 'es_vendedor')::boolean, v_perfil.es_vendedor, false);
    v_tipo := COALESCE(p_cambios ->> 'seller_type', v_perfil.seller_type, 'casual');
    v_nombre_negocio := CASE WHEN p_cambios ? 'nombre_negocio'
      THEN p_cambios ->> 'nombre_negocio' ELSE v_perfil.nombre_negocio END;

    IF NOT v_vendedor AND p_cambios ?| ARRAY[
      'seller_type', 'nombre_negocio', 'descripcion_negocio', 'metodos_pago_aceptados'
    ] THEN
      RAISE EXCEPTION 'Activa Modo Vendedor para editar tu negocio.' USING ERRCODE = '22023';
    END IF;
    IF v_vendedor AND v_tipo = 'business' AND NULLIF(btrim(v_nombre_negocio), '') IS NULL THEN
      RAISE EXCEPTION 'Escribe el nombre de la tienda.' USING ERRCODE = '22023', DETAIL = 'nombre_negocio';
    END IF;

    PERFORM public.update_profile_and_pause_products(
      v_uid,
      COALESCE(p_cambios ->> 'nombre', v_perfil.nombre),
      CASE WHEN p_cambios ? 'bio' THEN p_cambios ->> 'bio' ELSE v_perfil.bio END,
      CASE WHEN p_cambios ? 'foto' THEN p_cambios ->> 'foto' ELSE v_perfil.foto END,
      CASE WHEN p_cambios ? 'ubicacion' THEN p_cambios ->> 'ubicacion' ELSE v_perfil.ubicacion END,
      v_vendedor,
      v_tipo,
      v_nombre_negocio,
      CASE WHEN p_cambios ? 'descripcion_negocio' THEN p_cambios ->> 'descripcion_negocio' ELSE v_perfil.descripcion_negocio END,
      CASE WHEN p_cambios ? 'metodos_pago_aceptados' THEN p_cambios ->> 'metodos_pago_aceptados' ELSE v_perfil.metodos_pago_aceptados END
    );
  ELSE
    UPDATE public.profiles SET
      nombre = COALESCE(p_cambios ->> 'nombre', nombre),
      bio = CASE WHEN p_cambios ? 'bio' THEN p_cambios ->> 'bio' ELSE bio END,
      foto = CASE WHEN p_cambios ? 'foto' THEN p_cambios ->> 'foto' ELSE foto END,
      ubicacion = CASE WHEN p_cambios ? 'ubicacion' THEN p_cambios ->> 'ubicacion' ELSE ubicacion END
    WHERE id = v_uid;
  END IF;

  RETURN '{"saved": true}'::jsonb;
END;
$$;

REVOKE ALL ON FUNCTION public.guardar_edicion_perfil(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.guardar_edicion_perfil(jsonb) TO authenticated;

-- Avatares del perfil.
-- El bucket sigue público al descargar por URL. Listar y operar por nombre
-- requiere ser dueño del objeto y usar la carpeta de la cuenta.
DROP POLICY IF EXISTS avatar_read ON storage.objects;
CREATE POLICY avatar_read ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'avatars'
  AND owner_id = (SELECT auth.uid())::text
  AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
);

-- El alta crea la fila por el trigger de Auth. Sólo el OAuth de Google puede
-- precargar una foto de su CDN, con el proveedor registrado por Auth.
REVOKE INSERT (foto) ON public.profiles FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, nombre, foto)
  VALUES (
    NEW.id,
    COALESCE(NEW.email, ''),
    left(COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.raw_user_meta_data->>'name', ''), 100),
    CASE WHEN NEW.raw_app_meta_data->>'provider' = 'google'
      AND char_length(NEW.raw_user_meta_data->>'avatar_url') <= 2048
      AND NEW.raw_user_meta_data->>'avatar_url' ~ '^https://lh[0-9]+[.]googleusercontent[.]com/[^[:space:]?#]+$'
      THEN NEW.raw_user_meta_data->>'avatar_url' ELSE '' END
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE SCHEMA IF NOT EXISTS vicino_private;

CREATE OR REPLACE FUNCTION vicino_private.validar_foto_perfil()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_issuer text := auth.jwt()->>'iss';
  v_rol text := current_setting('role', true);
  v_prefijo text;
  v_nombre text;
BEGIN
  -- Los seeds y el mantenimiento ejecutados con un rol administrativo pueden
  -- conservar su procedencia; la comprobación se aplica a toda escritura del usuario.
  IF NEW.foto IS NULL OR NEW.foto = '' OR (
    v_uid IS NULL AND (
      v_rol IN ('postgres', 'supabase_admin', 'service_role')
      OR (v_rol = 'none' AND session_user IN ('postgres', 'supabase_admin', 'service_role'))
    )
  ) THEN
    RETURN NEW;
  END IF;

  -- El origen sale del JWT de sesión verificado por PostgREST.
  IF v_uid IS DISTINCT FROM NEW.id OR v_issuer IS NULL OR
    v_issuer !~ '^(https://[^/:?#[:space:]@]+(:[0-9]+)?|http://(127[.]0[.]0[.]1|localhost)(:[0-9]+)?)/auth/v1$'
  THEN
    RAISE EXCEPTION 'No pudimos validar la foto. Elige una imagen e inténtalo de nuevo.'
      USING ERRCODE = '22023', DETAIL = 'foto';
  END IF;
  v_prefijo := left(v_issuer, -8) || '/storage/v1/object/public/avatars/' || NEW.id::text || '/';
  v_nombre := substr(NEW.foto, char_length(v_prefijo) + 1);
  IF starts_with(NEW.foto, v_prefijo)
    AND v_nombre ~ '^avatar-([0-9]{13}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})[.]jpg$'
    AND EXISTS (
      SELECT 1 FROM storage.objects AS objeto
      WHERE objeto.bucket_id = 'avatars'
        AND objeto.name = NEW.id::text || '/' || v_nombre
        AND objeto.owner_id = v_uid::text
    )
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'No pudimos validar la foto. Elige una imagen e inténtalo de nuevo.'
    USING ERRCODE = '22023', DETAIL = 'foto';
END;
$$;

REVOKE ALL ON FUNCTION vicino_private.validar_foto_perfil() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS validar_foto_perfil ON public.profiles;
CREATE TRIGGER validar_foto_perfil
BEFORE UPDATE ON public.profiles
FOR EACH ROW WHEN (OLD.foto IS DISTINCT FROM NEW.foto)
EXECUTE FUNCTION vicino_private.validar_foto_perfil();

-- Cuotas del ID público. Una ventana por cuenta y operación, fuera de la API.
CREATE TABLE IF NOT EXISTS vicino_private.cuotas_id_perfil (
  usuario_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  operacion text NOT NULL CHECK (operacion IN ('consulta', 'cambio')),
  desde timestamptz NOT NULL,
  usados integer NOT NULL CHECK (usados > 0),
  PRIMARY KEY (usuario_id, operacion)
);
ALTER TABLE vicino_private.cuotas_id_perfil ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE vicino_private.cuotas_id_perfil FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION vicino_private.consumir_cuota_id_perfil(p_uid uuid, p_operacion text, p_costo integer)
RETURNS boolean LANGUAGE plpgsql SET search_path = ''
AS $cuota_id$
DECLARE
  v_ahora timestamptz := clock_timestamp();
  v_ventana interval := CASE WHEN p_operacion = 'consulta' THEN interval '1 minute' ELSE interval '1 hour' END;
  v_maximo integer := CASE WHEN p_operacion = 'consulta' THEN 60 ELSE 5 END;
BEGIN
  INSERT INTO vicino_private.cuotas_id_perfil AS c (usuario_id, operacion, desde, usados)
  VALUES (p_uid, p_operacion, v_ahora, p_costo)
  ON CONFLICT (usuario_id, operacion) DO UPDATE SET
    desde = CASE WHEN c.desde <= v_ahora - v_ventana THEN v_ahora ELSE c.desde END,
    usados = CASE WHEN c.desde <= v_ahora - v_ventana THEN p_costo ELSE c.usados + p_costo END
  WHERE c.desde <= v_ahora - v_ventana OR c.usados + p_costo <= v_maximo;
  RETURN FOUND;
END;
$cuota_id$;
REVOKE ALL ON FUNCTION vicino_private.consumir_cuota_id_perfil(uuid, text, integer)
  FROM PUBLIC, anon, authenticated, service_role;

-- Primera aplicación: mover los RPC históricos una sola vez. En staging ya
-- existen las funciones internas y los wrappers públicos; no mover de nuevo.
DO $rpc_id$
BEGIN
  IF to_regprocedure('vicino_private.set_username(text)') IS NULL THEN
    ALTER FUNCTION public.set_username(text) SET SCHEMA vicino_private;
  END IF;
  IF to_regprocedure('vicino_private.consultar_usuarios_onboarding(text,text[])') IS NULL THEN
    ALTER FUNCTION public.consultar_usuarios_onboarding(text, text[]) SET SCHEMA vicino_private;
  END IF;
END;
$rpc_id$;
REVOKE ALL ON FUNCTION vicino_private.set_username(text),
  vicino_private.consultar_usuarios_onboarding(text, text[]) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.set_username(p_username text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $guardar_id$
DECLARE
  v_uid uuid := auth.uid();
  v_entrada text := btrim(coalesce(p_username, ''));
  v_nuevo text := translate(v_entrada, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz');
  v_actual text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesión.' USING ERRCODE = '42501';
  END IF;
  SELECT username INTO v_actual FROM public.profiles WHERE id = v_uid FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No se encontró tu perfil.' USING ERRCODE = 'P0002';
  END IF;
  -- Un reintento sin cambios conserva el ID histórico y no consume su cuota.
  IF v_actual = v_entrada OR v_actual = v_nuevo THEN RETURN v_actual; END IF;
  IF NOT vicino_private.consumir_cuota_id_perfil(v_uid, 'cambio', 1) THEN
    RAISE EXCEPTION 'Alcanzaste el límite de cambios de ID. Intenta más tarde.' USING ERRCODE = 'PT429';
  END IF;
  RETURN vicino_private.set_username(v_nuevo);
END;
$guardar_id$;

CREATE OR REPLACE FUNCTION public.consultar_usuarios_onboarding(
  p_username text DEFAULT NULL,
  p_sugerencias text[] DEFAULT ARRAY[]::text[]
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $consultar_id$
DECLARE
  v_uid uuid := auth.uid();
  v_cantidad integer := coalesce(cardinality(p_sugerencias), 0);
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesión.' USING ERRCODE = '42501';
  END IF;
  IF char_length(coalesce(p_username, '')) > 100 OR v_cantidad > 30 THEN
    RAISE EXCEPTION 'Consulta de usuario inválida.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_uid) THEN
    RAISE EXCEPTION 'No se encontró tu perfil.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT vicino_private.consumir_cuota_id_perfil(v_uid, 'consulta', 1 + v_cantidad / 10) THEN
    RAISE EXCEPTION 'Espera un momento antes de volver a consultar.' USING ERRCODE = 'PT429';
  END IF;
  RETURN vicino_private.consultar_usuarios_onboarding(p_username, p_sugerencias);
END;
$consultar_id$;
REVOKE ALL ON FUNCTION public.set_username(text),
  public.consultar_usuarios_onboarding(text, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_username(text),
  public.consultar_usuarios_onboarding(text, text[]) TO authenticated;
