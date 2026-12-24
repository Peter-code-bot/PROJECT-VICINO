-- La decisión sobre una verificación de identidad vale para todo lo que se enseñó: también el tipo de documento y la
-- universidad.
--
-- El panel los manda dentro de p_fotos, con las claves tipo y universidad. Si ya no son los que están guardados, la base
-- contesta lo mismo que cuando cambian las fotos (PT409, fotos_cambiaron) y no cambia nada. Si no llegan, no se comparan.
-- Las firmas son las mismas.
--
-- TOPE DE LARGO. Mientras está por decidirse, una solicitud no guarda más de 2048 bytes en ninguna de sus tres rutas, en
-- el tipo ni en la universidad. El panel admite 2048 letras en cada uno (packages/shared/src/validators/admin.ts), y las
-- letras nunca son más que los bytes: lo que cabe aquí siempre se puede decidir desde ahí. Una ruta nueva mide 83
-- (verification-upload.tsx) y un enlace completo y firmado, de los antiguos, unos 500.
-- Va NOT VALID: las que ya están no se revisan. Y como un CHECK también se exige al cambiar una fila vieja, no cuenta en
-- las decididas: así una que pase del tope se puede rechazar, vaciar o retirar.
--
-- Para retirar una insignia ya dada: UPDATE public.seller_verification SET status = 'rejected' WHERE user_id = '…' AND status = 'approved'; el disparador hace lo demás.
--
-- FRENO. Parte del cuerpo de 20261226000200. Si el vivo es otro, se detiene sin aplicar nada.
--
-- VA DESPUÉS DE 20261226000200. Con la web da igual el orden: la que manda solo las fotos sigue decidiendo, y la que manda
-- también el tipo y la universidad decide con la función de antes, que no los lee.
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica. Se puede repetir.
-- Reversión: docs/rollback/20261228000600_verificacion_con_lo_que_se_enseno_rollback.sql.
-- Prueba: scripts/test-verificacion-con-lo-que-se-enseno-sql.ts.

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  c_anterior CONSTANT text := '99496611bdeaf2cc92b84657a12ec0ec';
  c_nueva    CONSTANT text := 'f79ccc47922867c5825600a519efca1a';
  v_viva     text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                       WHERE p.oid = to_regprocedure('vicino_guard.verificacion_con_estas_fotos(uuid,jsonb)'));
BEGIN
  IF v_viva IS NULL OR v_viva NOT IN (c_anterior, c_nueva) THEN
    RAISE EXCEPTION 'verificaciones: el cuerpo vivo de la comparación no es el revisado (md5 %). No se aplica nada.',
      coalesce(v_viva, 'no existe');
  END IF;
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

  -- Cada dato se compara solo si llega: hay paneles que mandan nada más las fotos.
  IF v_cambiaron
     OR (p_fotos ? 'tipo'        AND p_fotos ->> 'tipo'        IS DISTINCT FROM v_fila.document_type)
     OR (p_fotos ? 'universidad' AND p_fotos ->> 'universidad' IS DISTINCT FROM v_fila.university_name) THEN
    RAISE EXCEPTION 'Los datos de esa verificación cambiaron' USING ERRCODE = 'PT409', HINT = 'fotos_cambiaron';
  END IF;
  RETURN v_todas;
END;
$function$;

COMMENT ON FUNCTION vicino_guard.verificacion_con_estas_fotos(uuid, jsonb) IS
  'Bloquea la solicitud y comprueba que quien llama es admin, que sigue pendiente y que es la que se enseñó, según p_fotos: {selfie, frente, reverso}, cada una con ruta y version, y, si llegan, {tipo, universidad}. Devuelve si se enseñaron todas las fotos. La llaman aprobar_verificacion_con_fotos y rechazar_verificacion_con_fotos; ninguna sesión la puede ejecutar.';

REVOKE ALL ON FUNCTION vicino_guard.verificacion_con_estas_fotos(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;

DO $tope$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c
                  WHERE c.conrelid = 'public.seller_verification'::regclass
                    AND c.conname = 'seller_verification_textos_hasta_2048') THEN
    -- greatest() no cuenta los nulos, y con todos nulos el CHECK pasa.
    ALTER TABLE public.seller_verification ADD CONSTRAINT seller_verification_textos_hasta_2048 CHECK (
      coalesce(status, 'pending') <> 'pending'
      OR greatest(octet_length(selfie_url), octet_length(ine_front_url), octet_length(ine_back_url),
                  octet_length(document_type), octet_length(university_name)) <= 2048
    ) NOT VALID;
  END IF;
END
$tope$;
