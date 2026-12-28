-- La decisión sobre una verificación de identidad lleva las fotos que se enseñaron.
--
-- Al aprobar o rechazar, el panel manda por cada foto la ruta guardada y la versión del archivo que pintó. La base
-- bloquea la solicitud y las compara con las que hay en ese momento. Si algo no cuadra no cambia nada, no anota nada
-- y contesta PT409 con uno de estos motivos en HINT:
--
--   fotos_cambiaron   alguna foto ya no es la que se enseñó.
--   foto_sin_mostrar  una foto llegó sin versión: no se pudo enseñar. Para aprobar hacen falta todas; rechazar se puede.
--   ya_decidida       la solicitud ya no está pendiente. La primera decisión vale y la segunda no se anota.
--
-- La versión es el updated_at del archivo en Storage, el mismo reloj con el que el panel sabe si la nota de la IA es de
-- esas fotos.
--
-- Con las fotos comprobadas deciden approve_verification_atomic y reject_verification_atomic, sin cambios: ahí siguen
-- quién puede, la insignia, los puntos y la fila de audit_log.
--
-- FRENO. Cuenta con los cuerpos de 20261221201500. Si los vivos son otros, se detiene sin aplicar nada.
--
-- SE APLICA ANTES DE PUBLICAR LA WEB QUE LA USA. No quita ni cambia nada: la web de hoy sigue igual. Con la web nueva
-- ya publicada sigue 20261226000300_decidir_verificacion_permisos.sql.
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica. Se puede repetir.
-- Reversión: docs/rollback/20261226000200_decidir_verificacion_con_fotos_rollback.sql.
-- Prueba: scripts/test-decidir-verificacion-con-fotos-sql.ts.

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     record;
  v_md5 text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.approve_verification_atomic(uuid,uuid)', '44ece18ad6cac4202c060527e85dbd88'),
      ('public.reject_verification_atomic(uuid,text)',  '7667feb3bab4c2876d85f58f8de63e12')
    ) t(funcion, esperado)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
               WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS DISTINCT FROM v.esperado THEN
      RAISE EXCEPTION 'verificaciones: el cuerpo vivo de % no es el revisado (md5 %). No se aplica nada.', v.funcion, v_md5;
    END IF;
  END LOOP;
END
$freno$;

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

CREATE OR REPLACE FUNCTION public.aprobar_verificacion_con_fotos(p_verification_id uuid, p_user_id uuid, p_fotos jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
  IF NOT vicino_guard.verificacion_con_estas_fotos(p_verification_id, p_fotos) THEN
    RAISE EXCEPTION 'Falta enseñar alguna foto' USING ERRCODE = 'PT409', HINT = 'foto_sin_mostrar';
  END IF;
  RETURN public.approve_verification_atomic(p_verification_id, p_user_id);
END;
$function$;

COMMENT ON FUNCTION public.aprobar_verificacion_con_fotos(uuid, uuid, jsonb) IS
  'Aprueba una verificación pendiente si sus fotos son las que se enseñaron (p_fotos) y se enseñaron todas. Solo admin.';

CREATE OR REPLACE FUNCTION public.rechazar_verificacion_con_fotos(p_verification_id uuid, p_note text, p_fotos jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
  PERFORM vicino_guard.verificacion_con_estas_fotos(p_verification_id, p_fotos);
  RETURN public.reject_verification_atomic(p_verification_id, p_note);
END;
$function$;

COMMENT ON FUNCTION public.rechazar_verificacion_con_fotos(uuid, text, jsonb) IS
  'Rechaza una verificación pendiente si sus fotos son las que se enseñaron (p_fotos). Solo admin.';

REVOKE ALL ON FUNCTION public.aprobar_verificacion_con_fotos(uuid, uuid, jsonb),
                       public.rechazar_verificacion_con_fotos(uuid, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.aprobar_verificacion_con_fotos(uuid, uuid, jsonb),
                          public.rechazar_verificacion_con_fotos(uuid, text, jsonb)
  TO authenticated;

DO $verifica$
DECLARE
  v_funcion regprocedure;
BEGIN
  FOREACH v_funcion IN ARRAY ARRAY[
    'public.aprobar_verificacion_con_fotos(uuid,uuid,jsonb)',
    'public.rechazar_verificacion_con_fotos(uuid,text,jsonb)'
  ]::regprocedure[] LOOP
    IF NOT (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = v_funcion)
       OR NOT has_function_privilege('authenticated', v_funcion, 'EXECUTE')
       OR has_function_privilege('anon', v_funcion, 'EXECUTE') THEN
      RAISE EXCEPTION 'verificaciones: % no quedó como debe', v_funcion;
    END IF;
  END LOOP;
  IF has_function_privilege('authenticated', 'vicino_guard.verificacion_con_estas_fotos(uuid,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'verificaciones: una sesión puede ejecutar la comparación';
  END IF;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
