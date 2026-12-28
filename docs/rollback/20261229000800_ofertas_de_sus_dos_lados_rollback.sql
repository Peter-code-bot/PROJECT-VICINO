-- Reversión de 20261229000800_ofertas_de_sus_dos_lados.sql.
-- Hace falta antes de publicar una web que no use contar_ofertas: sin esto, una solicitud ajena con ofertas diría que
-- no tiene. No toca ninguna oferta.
-- La solicitud y el centro de ayuda dicen que cada oferta solo la ven sus dos lados: si esto se queda así, hay que quitar
-- también esos dos textos.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER POLICY request_responses_select ON public.request_responses
  TO public
  USING (
    EXISTS (
      SELECT 1 FROM public.purchase_requests pr
      WHERE pr.id = request_responses.request_id
        AND (pr.status = 'open' OR pr.buyer_id = auth.uid())
    )
    OR seller_id = auth.uid()
  );
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261229000800';

COMMIT;
