-- Reversión de 20261228000600_verificacion_con_lo_que_se_enseno.sql.
-- Devuelve la comparación de 20261226000200, que mira solo las fotos, y quita el tope de largo. No toca ninguna
-- verificación. Con la web da igual el orden: lo que mande de más no se lee.
-- Va antes que el regreso de 20261226000200. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  c_anterior CONSTANT text := '99496611bdeaf2cc92b84657a12ec0ec';
  c_nueva    CONSTANT text := 'f79ccc47922867c5825600a519efca1a';
  v_viva     text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                       WHERE p.oid = to_regprocedure('vicino_guard.verificacion_con_estas_fotos(uuid,jsonb)'));
BEGIN
  IF v_viva IS NULL OR v_viva NOT IN (c_anterior, c_nueva) THEN
    RAISE EXCEPTION 'verificaciones: el cuerpo vivo de la comparación no es el revisado (md5 %). No se deshace nada.',
      coalesce(v_viva, 'no existe');
  END IF;
END
$freno$;

-- Igual letra por letra que en 20261226000200.
CREATE OR REPLACE FUNCTION vicino_guard.verificacion_con_estas_fotos(p_verification_id uuid, p_fotos jsonb)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  -- Storage contesta la fecha en milisegundos y la base la guarda en microsegundos.
  c_margen  CONSTANT interval := interval '1 millisecond';
  c_publica CONSTANT text := '/object/public/verification-documents/';
  c_firmada CONSTANT text := '/object/sign/verification-documents/';
  v_fila      public.seller_verification%ROWTYPE;
  v_cambiaron boolean;
  v_todas     boolean;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles r
     WHERE r.user_id = (SELECT auth.uid()) AND r.role = 'admin'::public.app_role
  ) THEN
    RAISE EXCEPTION 'Solo un admin puede decidir una verificación' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_fila FROM public.seller_verification WHERE id = p_verification_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Verificación no encontrada' USING ERRCODE = 'P0002';
  END IF;

  -- Sin estado es lo mismo que pendiente.
  IF coalesce(v_fila.status::text, 'pending') <> 'pending' THEN
    RAISE EXCEPTION 'Esa verificación ya está decidida' USING ERRCODE = 'PT409', HINT = 'ya_decidida';
  END IF;

  SELECT bool_or(guardada.ruta IS DISTINCT FROM mostrada.ruta
                 OR (mostrada.version IS NOT NULL
                     AND (o.updated_at BETWEEN mostrada.version - c_margen AND mostrada.version + c_margen) IS NOT TRUE)),
         bool_and(guardada.ruta IS NULL OR mostrada.version IS NOT NULL)
    INTO v_cambiaron, v_todas
    FROM (VALUES ('selfie',  v_fila.selfie_url),
                 ('frente',  v_fila.ine_front_url),
                 ('reverso', v_fila.ine_back_url)) AS guardada (cual, ruta)
   CROSS JOIN LATERAL (SELECT p_fotos -> guardada.cual ->> 'ruta'                   AS ruta,
                              (p_fotos -> guardada.cual ->> 'version')::timestamptz AS version) AS mostrada
    -- La columna guarda la ruta dentro del bucket o el enlace completo. El nombre del archivo sale igual que en
    -- extractStoragePath (apps/web/app/admin/verifications/page.tsx): el que enseña el panel es el que se compara.
    LEFT JOIN storage.objects o
      ON o.bucket_id = 'verification-documents'
     AND o.name = CASE
           WHEN strpos(guardada.ruta, c_publica) > 0 THEN split_part(split_part(guardada.ruta, c_publica, 2), '?', 1)
           WHEN strpos(guardada.ruta, c_firmada) > 0 THEN split_part(split_part(guardada.ruta, c_firmada, 2), '?', 1)
           ELSE guardada.ruta
         END;

  IF v_cambiaron THEN
    RAISE EXCEPTION 'Las fotos de esa verificación cambiaron' USING ERRCODE = 'PT409', HINT = 'fotos_cambiaron';
  END IF;
  RETURN v_todas;
END;
$function$;

COMMENT ON FUNCTION vicino_guard.verificacion_con_estas_fotos(uuid, jsonb) IS
  'Bloquea la solicitud y comprueba que quien llama es admin, que sigue pendiente y que sus fotos son las de p_fotos: {selfie, frente, reverso}, cada una con ruta y version. Devuelve si se enseñaron todas. La llaman aprobar_verificacion_con_fotos y rechazar_verificacion_con_fotos; ninguna sesión la puede ejecutar.';

REVOKE ALL ON FUNCTION vicino_guard.verificacion_con_estas_fotos(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.seller_verification DROP CONSTRAINT IF EXISTS seller_verification_textos_hasta_2048;
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261228000600';

COMMIT;
