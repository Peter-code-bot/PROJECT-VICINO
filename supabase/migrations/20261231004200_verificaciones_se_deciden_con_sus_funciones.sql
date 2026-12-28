-- Las verificaciones de identidad se deciden con sus funciones.
--
-- Con una sesion, por la tabla cada quien escribe nada mas su propia solicitud, y siempre pendiente. La de otra persona se decide
-- con aprobar_verificacion_con_fotos y rechazar_verificacion_con_fotos (20261226000200), que comparan lo que se enseno.
--
-- La politica del admin conserva la lectura de la cola; lo que se escriba con ella no pasa. Escribir sobre una solicitud ajena
-- contesta 42501.
--
-- QUE NO CAMBIA: mandar y volver a mandar la propia, tambien si es de alguien del equipo; el analisis automatico y la purga de
-- documentos, que van con service_role; las funciones del panel, que corren como su dueno; y lo que se hace a mano como postgres.
--
-- ORDEN CON LA WEB: ninguno. El panel ya decide con las dos funciones desde 20261226000300, y no escribe en la tabla.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231004200_verificaciones_se_deciden_con_sus_funciones_rollback.sql
-- Prueba: scripts/test-verificaciones-se-deciden-con-funciones-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_otras text;
BEGIN
  IF to_regprocedure('public.aprobar_verificacion_con_fotos(uuid,uuid,jsonb)') IS NULL
     OR to_regprocedure('public.rechazar_verificacion_con_fotos(uuid,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'verificaciones: falta 20261226000200. No se aplica nada.';
  END IF;
  -- La regla vale si nadie mas deja escribir: las dos de cada quien piden que la fila sea suya y quede pendiente.
  SELECT string_agg(p.policyname, ', ' ORDER BY p.policyname) INTO v_otras
    FROM pg_catalog.pg_policies p
   WHERE p.schemaname = 'public' AND p.tablename = 'seller_verification' AND p.permissive = 'PERMISSIVE'
     AND p.cmd IN ('INSERT', 'UPDATE', 'ALL')
     AND p.policyname <> 'Admin can manage verifications'
     AND NOT (p.policyname IN ('Users can submit verification', 'Users can update own verification')
              AND coalesce(p.with_check, '') LIKE '%uid()%user_id%' AND coalesce(p.with_check, '') LIKE '%pending%');
  IF v_otras IS NOT NULL THEN
    RAISE EXCEPTION 'verificaciones: estas politicas no son las revisadas: %. No se aplica nada.', v_otras;
  END IF;
END
$freno$;

-- Si la politica no existe, ALTER falla y no se aplica nada.
ALTER POLICY "Admin can manage verifications" ON public.seller_verification WITH CHECK (false);

COMMENT ON POLICY "Admin can manage verifications" ON public.seller_verification IS
  'El admin lee la cola. Decidir va por aprobar_verificacion_con_fotos y rechazar_verificacion_con_fotos: con esta politica no se escribe ninguna fila.';
