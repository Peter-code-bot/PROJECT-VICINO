-- Editar una oferta pide lo mismo que hacerla.
--
-- request_responses_insert exige que la solicitud este abierta y vigente, que sea de otra
-- persona y que quien oferta la pueda ver. request_responses_update solo miraba que la
-- oferta fuera tuya. Desde aqui las dos piden lo mismo.
--
-- Que NO cambia: quien ve las solicitudes y las ofertas, y quien puede ofertar. La app no
-- edita ofertas (offers-list.tsx solo inserta), asi que no hay que tocarla ni importa el
-- orden.
--
-- «La pueda ver» incluye los bloqueos: purchase_requests_select pasa por profiles, y
-- block_aware_profiles_select esconde a quien tiene un bloqueo contigo en cualquier
-- sentido. Por eso el freno comprueba tambien esas dos reglas.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261222210000_editar_oferta_como_ofertar_rollback.sql
-- Prueba: scripts/test-editar-oferta-sql.ts

-- Huella de las reglas vivas en produccion el 22-dic-2026, sin espacios ni «public.». Con
-- cualquier otra, o con una regla de mas en esas operaciones, no se toca nada.
DO $preflight$
DECLARE
  v_vivas text[];
  v_base text[] := ARRAY[
    'profiles.block_aware_profiles_select c6122b4a02ca6deec453b340c42b9a16',
    'purchase_requests.purchase_requests_select 5e9b7bfae302c719278a2c54c0bb2eff',
    'request_responses.request_responses_insert ad3dadae20b9f2da75193f4e6ad67f29'];
BEGIN
  SELECT array_agg(c.relname || '.' || p.polname || ' ' || md5(regexp_replace(
           concat_ws('|', p.polcmd, p.polpermissive, p.polroles::text,
                     coalesce(pg_get_expr(p.polqual, p.polrelid), '-'),
                     coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '-')),
           '\mpublic\.|\s+', '', 'g')) ORDER BY c.relname, p.polname)
    INTO v_vivas
    FROM pg_policy p
    JOIN pg_class c ON c.oid = p.polrelid
   WHERE (c.oid IN ('public.profiles'::regclass, 'public.purchase_requests'::regclass) AND p.polcmd IN ('r', '*'))
      OR (c.oid = 'public.request_responses'::regclass AND p.polcmd IN ('a', 'w', '*'));

  IF v_vivas IS DISTINCT FROM v_base || 'request_responses.request_responses_update c53c588dddd9bb1cd8e4db8142b6f939'::text
     AND v_vivas IS DISTINCT FROM v_base || 'request_responses.request_responses_update 3b870827e689ea9f22c4bb7c0c95f63b'::text THEN
    RAISE EXCEPTION 'las reglas de solicitudes no son las conocidas: parte de las vivas y rehaz esta migracion. Vivas: %', v_vivas;
  END IF;
END
$preflight$;

ALTER POLICY request_responses_update ON public.request_responses
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND seller_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.purchase_requests pr
       WHERE pr.id = request_responses.request_id
         AND pr.status = 'open'::public.request_status
         AND pr.expires_at > now()
         AND pr.buyer_id <> auth.uid()
    )
    AND NOT (SELECT vicino_guard.cuenta_suspendida())
  );

DO $post$
BEGIN
  IF (SELECT count(DISTINCT pg_get_expr(p.polwithcheck, p.polrelid))
        FROM pg_policy p
       WHERE p.polrelid = 'public.request_responses'::regclass
         AND p.polname IN ('request_responses_insert', 'request_responses_update')) <> 1 THEN
    RAISE EXCEPTION 'editar una oferta no quedo pidiendo lo mismo que hacerla';
  END IF;
END
$post$;
