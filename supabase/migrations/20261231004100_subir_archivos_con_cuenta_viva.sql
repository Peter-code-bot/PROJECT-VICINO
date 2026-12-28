-- Subir archivos: solo quien tiene su cuenta.
--
-- Una sesion abierta en otra pestana dura mas que la cuenta. Con esta regla, en cuanto los datos de la cuenta se borraron ya no
-- entra ningun archivo suyo, y lo que delete-account barre se queda barrido.
--
-- Es restrictiva: se suma a las reglas de cada bucket, no abre nada. Una cuenta oculta o suspendida no cambia aqui. El servidor
-- (service_role) sube como siempre.
--
-- ORDEN CON LA WEB Y CON LA FUNCION: ninguno. Toda cuenta que usa la app tiene su perfil: nace con ella (handle_new_user).
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231004100_subir_archivos_con_cuenta_viva_rollback.sql
-- Prueba: scripts/test-subir-con-cuenta-viva-sql.ts

SET LOCAL lock_timeout = '5s';

-- SECURITY DEFINER: lo que cada quien puede leer de profiles no decide si puede subir.
CREATE OR REPLACE FUNCTION vicino_private.mi_cuenta_existe()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()));
$function$;

COMMENT ON FUNCTION vicino_private.mi_cuenta_existe() IS
  'Si la cuenta de la sesion sigue existiendo. La usa la regla subir_con_cuenta_viva de storage.objects.';

REVOKE ALL ON FUNCTION vicino_private.mi_cuenta_existe() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION vicino_private.mi_cuenta_existe() TO authenticated;

DO $regla$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies
                  WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'subir_con_cuenta_viva') THEN
    CREATE POLICY subir_con_cuenta_viva ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
      WITH CHECK ((SELECT vicino_private.mi_cuenta_existe()));
  END IF;
END
$regla$;

DO $despues$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies
                  WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'subir_con_cuenta_viva'
                    AND permissive = 'RESTRICTIVE' AND cmd = 'INSERT' AND roles = '{authenticated}'
                    AND with_check LIKE '%mi_cuenta_existe()%') THEN
    RAISE EXCEPTION 'La regla subir_con_cuenta_viva no quedo como se esperaba. No se aplica nada.';
  END IF;
END
$despues$;
