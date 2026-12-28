-- Las ofertas de una solicitud las leen sus dos lados: quien la publicó y, cada quien la suya, quien la hizo.
--
-- Quien va a ofertar ve cuántas hay, con contar_ofertas (20261229000700), no lo que dicen ni de cuánto son. Y si hay un
-- bloqueo entre las dos cuentas, en cualquier sentido, quien publicó tampoco lee la oferta de la otra: la página ya no
-- la enseñaba. Hacerla, editarla y quitarla quedan igual.
--
-- ORDEN CON LA WEB: da igual mientras no haya solicitudes abiertas. Con la web anterior a contar_ofertas, una solicitud
-- ajena con ofertas dice «Aún no hay ofertas».
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261229000800_ofertas_de_sus_dos_lados_rollback.sql
-- Prueba: scripts/test-ofertas-de-sus-dos-lados-sql.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. Sin la función, la página de la solicitud se quedaría sin su número.
DO $freno$
BEGIN
  IF to_regprocedure('public.contar_ofertas(uuid)') IS NULL THEN
    RAISE EXCEPTION 'FRENO: falta 20261229000700_contar_ofertas. No se aplica nada.';
  END IF;
END
$freno$;

ALTER POLICY request_responses_select ON public.request_responses
  TO authenticated
  USING (
    seller_id = (SELECT auth.uid())
    OR (
      EXISTS (SELECT 1 FROM public.purchase_requests pr
               WHERE pr.id = request_responses.request_id AND pr.buyer_id = (SELECT auth.uid()))
      AND NOT (seller_id = ANY ((SELECT vicino_guard.bloqueados_conmigo())::uuid[]))
    )
  );

DO $verifica$
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_policies p
       WHERE p.schemaname = 'public' AND p.tablename = 'request_responses' AND p.cmd IN ('SELECT', 'ALL')) <> 1
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies p
                     WHERE p.schemaname = 'public' AND p.tablename = 'request_responses' AND p.cmd = 'SELECT'
                       AND p.roles = ARRAY['authenticated'::name] AND p.qual LIKE '%buyer_id%'
                       AND p.qual LIKE '%bloqueados_conmigo%' AND p.qual NOT LIKE '%status%')
     OR NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = 'public.request_responses'::regclass) THEN
    RAISE EXCEPTION 'request_responses: permisos inesperados';
  END IF;
END
$verifica$;
