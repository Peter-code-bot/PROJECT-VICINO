-- Reconcilia con produccion tres candados de columnas que produccion tiene
-- desde hace meses, aplicados fuera de las migraciones, y que el repo no
-- declaraba (rescate de #32, 6-dic-2026).
--
-- POR QUE. Los GRANT de estas tablas van columna por columna (CLAUDE.md), pero
-- el repo nunca quito el privilegio de TABLA ENTERA que dan los permisos por
-- defecto de Supabase (ALL sobre public a anon y authenticated); en produccion
-- se quito a mano. Una base armada desde el repo (un staging nuevo, una rama
-- de Supabase, un supabase db reset en local) quedaba asi:
--   - SELECT de profiles entero para anon y authenticated: email, telefono,
--     rfc, ubicacion_lat, ubicacion_lng y fcm_token de cualquier cuenta;
--   - UPDATE de products_services entero para authenticated: creador_id,
--     categoria_id, los contadores (vistas, ventas, favoritos) e is_hidden;
--   - UPDATE de reviews entero para authenticated: rating, visible, etc.;
--   - y UPDATE de las dos ultimas tambien para anon.
--
-- QUE DECLARA. Las listas de produccion, leidas el 6-dic-2026 (solo lectura):
-- SELECT de profiles (anon 42 columnas, authenticated 49), UPDATE de
-- products_services para authenticated (25) y UPDATE de reviews para
-- authenticated (respuesta y respuesta_fecha). anon no escribe en ninguna de
-- las dos. ubicacion_precision existe en produccion pero no en el repo (la
-- trae #101): la declara su propia migracion. products_services.estado
-- tambien existe solo en produccion y ninguna migracion la crea: donde falte,
-- se salta con un NOTICE.
--
-- EN PRODUCCION NO CAMBIA NADA. Quita el privilegio de tabla solo si esta (en
-- produccion no esta) y concede solo las columnas que falten (en produccion
-- no falta ninguna): alli no ejecuta ni un GRANT ni un REVOKE. Donde si quita
-- el de tabla, vuelve a conceder los GRANT de columna que ya hubiera, porque
-- el REVOKE de tabla se los lleva. scripts/test-reconciliar-candados-columnas.ts
-- lo comprueba con las ACL de produccion: no cambia ni una entrada.
--
-- Una columna nueva que el cliente lea o escriba lleva su GRANT en SU
-- migracion, como dice CLAUDE.md; esta no se edita.

SET LOCAL lock_timeout = '5s';

DO $reconciliar$
DECLARE
  par record;
  previas text;
BEGIN
  -- 1. El privilegio de tabla entera, fuera; solo si esta. Un REVOKE de tabla
  --    se lleva tambien los GRANT de columna de ese rol y privilegio: los que
  --    ya hubiera (los de una migracion anterior, como ubicacion_precision de
  --    #101) se vuelven a conceder tal cual, para no perder ninguno.
  FOR par IN
    SELECT * FROM (VALUES
      ('anon', 'public.profiles', 'SELECT'),
      ('authenticated', 'public.profiles', 'SELECT'),
      ('anon', 'public.products_services', 'UPDATE'),
      ('authenticated', 'public.products_services', 'UPDATE'),
      ('anon', 'public.reviews', 'UPDATE'),
      ('authenticated', 'public.reviews', 'UPDATE')
    ) AS t(rol, tabla, privilegio)
  LOOP
    IF has_table_privilege(par.rol, par.tabla, par.privilegio) THEN
      SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum)
        INTO previas
        FROM pg_attribute a, aclexplode(a.attacl) x
       WHERE a.attrelid = par.tabla::regclass AND a.attnum > 0 AND NOT a.attisdropped
         AND x.grantee = par.rol::regrole::oid AND x.privilege_type = par.privilegio;
      EXECUTE format('REVOKE %s ON TABLE %s FROM %I', par.privilegio, par.tabla, par.rol);
      IF previas IS NOT NULL THEN
        EXECUTE format('GRANT %s (%s) ON TABLE %s TO %I', par.privilegio, previas, par.tabla, par.rol);
      END IF;
    END IF;
  END LOOP;

  -- 2. Las columnas de produccion; solo las que falten. Una columna que esta
  --    base no tiene se salta: products_services.estado existe en produccion
  --    pero ninguna migracion del repo la crea, y una base armada desde el
  --    repo no puede romper por eso.
  FOR par IN
    SELECT t.rol, t.tabla, t.privilegio, c.columna
      FROM (VALUES
        ('anon', 'public.profiles', 'SELECT', ARRAY[
          'average_rating', 'average_rating_as_buyer', 'average_rating_as_seller', 'bio',
          'categoria_negocio', 'created_at', 'descripcion_negocio', 'display_name', 'es_vendedor',
          'facebook_messenger', 'facebook_ruta', 'foto', 'google_maps_url', 'google_resenas_url', 'id',
          'instagram_usuario', 'is_hidden', 'is_verified', 'last_seen_at', 'linkedin_ruta',
          'metodos_pago_aceptados', 'nombre', 'nombre_negocio', 'pinterest_usuario', 'reviews_count',
          'reviews_count_as_buyer', 'reviews_count_as_seller', 'seller_type', 'telegram_usuario',
          'threads_usuario', 'tiktok_usuario', 'total_sales', 'trust_level', 'trust_points', 'ubicacion',
          'updated_at', 'user_id', 'username', 'verified_at', 'whatsapp_numero', 'x_usuario', 'youtube_ruta'
        ]),
        ('authenticated', 'public.profiles', 'SELECT', ARRAY[
          'alta_vendedor_paso', 'average_rating', 'average_rating_as_buyer', 'average_rating_as_seller', 'bio',
          'categoria_negocio', 'created_at', 'descripcion_negocio', 'display_name', 'es_vendedor',
          'facebook_messenger', 'facebook_ruta', 'foto', 'google_maps_url', 'google_resenas_url',
          'has_seen_onboarding', 'id', 'instagram_usuario', 'intereses', 'is_hidden', 'is_verified',
          'last_seen_at', 'linkedin_ruta', 'metodos_pago_aceptados', 'nombre', 'nombre_negocio',
          'notification_preferences', 'onboarding_camino', 'onboarding_paso', 'onboarding_revision',
          'pinterest_usuario', 'reviews_count', 'reviews_count_as_buyer', 'reviews_count_as_seller',
          'seller_type', 'telegram_usuario', 'threads_usuario', 'tiktok_usuario', 'total_sales',
          'trust_level', 'trust_points', 'ubicacion', 'updated_at', 'user_id', 'username', 'verified_at',
          'whatsapp_numero', 'x_usuario', 'youtube_ruta'
        ]),
        ('authenticated', 'public.products_services', 'UPDATE', ARRAY[
          'allow_appointments', 'appointment_duration_minutes', 'appointment_end_time',
          'appointment_start_time', 'color', 'delivery_radius_km', 'descripcion', 'descripcion_en', 'estado',
          'estatus', 'galeria_imagenes', 'gallery_layout', 'gallery_sizes', 'imagen_principal', 'modo_precio',
          'precio', 'precio_negociable', 'slug', 'sort_order', 'tipo_entrega', 'titulo', 'titulo_en',
          'ubicacion', 'ubicacion_geo', 'updated_at'
        ]),
        ('authenticated', 'public.reviews', 'UPDATE', ARRAY['respuesta', 'respuesta_fecha'])
      ) AS t(rol, tabla, privilegio, columnas),
      unnest(t.columnas) AS c(columna)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_attribute
       WHERE attrelid = par.tabla::regclass AND attname = par.columna
         AND attnum > 0 AND NOT attisdropped
    ) THEN
      RAISE NOTICE '%: no existe la columna %, no se concede', par.tabla, par.columna;
      CONTINUE;
    END IF;
    IF NOT has_column_privilege(par.rol, par.tabla, par.columna, par.privilegio) THEN
      EXECUTE format('GRANT %s (%I) ON TABLE %s TO %I', par.privilegio, par.columna, par.tabla, par.rol);
    END IF;
  END LOOP;
END
$reconciliar$;

DO $verify$
DECLARE
  par record;
BEGIN
  FOR par IN
    SELECT * FROM (VALUES
      ('anon', 'public.profiles', 'SELECT'),
      ('authenticated', 'public.profiles', 'SELECT'),
      ('anon', 'public.products_services', 'UPDATE'),
      ('authenticated', 'public.products_services', 'UPDATE'),
      ('anon', 'public.reviews', 'UPDATE'),
      ('authenticated', 'public.reviews', 'UPDATE')
    ) AS t(rol, tabla, privilegio)
  LOOP
    IF has_table_privilege(par.rol, par.tabla, par.privilegio) THEN
      RAISE EXCEPTION '% conserva % de tabla entera en %', par.rol, par.privilegio, par.tabla;
    END IF;
  END LOOP;

  -- Lo que no puede volver por una columna suelta.
  FOR par IN
    SELECT t.rol, t.tabla, t.privilegio, c.columna
      FROM (VALUES
        ('anon', 'public.profiles', 'SELECT',
          ARRAY['email', 'telefono', 'rfc', 'ubicacion_lat', 'ubicacion_lng', 'fcm_token']),
        ('authenticated', 'public.profiles', 'SELECT',
          ARRAY['email', 'telefono', 'rfc', 'ubicacion_lat', 'ubicacion_lng', 'fcm_token']),
        ('authenticated', 'public.products_services', 'UPDATE',
          ARRAY['creador_id', 'categoria_id', 'vistas_count', 'ventas_count', 'favoritos_count', 'is_hidden']),
        ('authenticated', 'public.reviews', 'UPDATE',
          ARRAY['rating', 'visible', 'is_hidden', 'comentario', 'reviewer_id', 'reviewed_id', 'reportada'])
      ) AS t(rol, tabla, privilegio, columnas),
      unnest(t.columnas) AS c(columna)
     WHERE EXISTS (
       SELECT 1 FROM pg_attribute a
        WHERE a.attrelid = t.tabla::regclass AND a.attname = c.columna
          AND a.attnum > 0 AND NOT a.attisdropped
     )
  LOOP
    IF has_column_privilege(par.rol, par.tabla, par.columna, par.privilegio) THEN
      RAISE EXCEPTION '% puede % (%) en %', par.rol, par.privilegio, par.columna, par.tabla;
    END IF;
  END LOOP;

  IF has_any_column_privilege('anon', 'public.products_services', 'UPDATE')
     OR has_any_column_privilege('anon', 'public.reviews', 'UPDATE') THEN
    RAISE EXCEPTION 'anon conserva UPDATE en products_services o en reviews';
  END IF;
END
$verify$;

-- VERIFY (a mano, solo lectura):
--   SELECT table_name, grantee, privilege_type, count(*)
--     FROM information_schema.column_privileges
--    WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated')
--      AND table_name IN ('profiles', 'products_services', 'reviews')
--    GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;
--   -- profiles SELECT: anon 42, authenticated 49; products_services UPDATE:
--   -- authenticated 26 en produccion (las 25 de aqui y ubicacion_precision),
--   -- 24 en una base armada desde el repo (sin estado); reviews UPDATE:
--   -- authenticated 2.
