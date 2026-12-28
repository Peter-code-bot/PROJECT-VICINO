-- Los documentos de una verificacion se suben con la constancia de consentimiento ya guardada.
--
-- Es el orden que sigue la pantalla: primero se marca la casilla y se guarda la constancia, despues se sube. Vale la de cualquier
-- version del aviso, igual que en la pantalla.
--
-- Es restrictiva: se suma a las reglas del bucket verification-documents, no abre nada, y los demas buckets no cambian. Leer y quitar
-- lo propio sigue igual. El servidor (service_role) no pasa por aqui.
--
-- ORDEN CON LA WEB: ninguno. La de hoy ya guarda la constancia antes de dejar subir.
--
-- FRENO. La funcion que contesta tiene que ser la de 20261231001900 y poder llamarse con sesion: si no, nadie subiria nada.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231007000_documentos_con_constancia_guardada_rollback.sql
-- Prueba: scripts/test-documentos-con-constancia-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.tiene_consentimiento_biometrico(uuid)') AND p.prosecdef
                    AND md5(replace(p.prosrc, chr(13), '')) = 'ae43bcfd713a6463d4c93cbd7e7e2faa'
                    AND has_function_privilege('authenticated', p.oid, 'EXECUTE')) THEN
    RAISE EXCEPTION 'documentos: la funcion que contesta por la constancia no es la revisada. No se aplica nada.';
  END IF;
END
$freno$;

DO $regla$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies
                  WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'documentos_con_constancia') THEN
    CREATE POLICY documentos_con_constancia ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
      WITH CHECK (
        bucket_id IS DISTINCT FROM 'verification-documents'
        OR (SELECT public.tiene_consentimiento_biometrico((SELECT auth.uid())))
      );
  END IF;
END
$regla$;

DO $despues$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies
                  WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'documentos_con_constancia'
                    AND permissive = 'RESTRICTIVE' AND cmd = 'INSERT' AND roles = '{authenticated}'
                    AND with_check LIKE '%verification-documents%' AND with_check LIKE '%tiene_consentimiento_biometrico(%auth.uid()%') THEN
    RAISE EXCEPTION 'La regla documentos_con_constancia no quedo como se esperaba. No se aplica nada.';
  END IF;
END
$despues$;
