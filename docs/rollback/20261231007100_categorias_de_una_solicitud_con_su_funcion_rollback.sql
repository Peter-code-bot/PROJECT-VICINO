-- Reversion de 20261231007100_categorias_de_una_solicitud_con_su_funcion.sql.
-- Deja la regla y el permiso como estaban el 28-dic-2026. No toca ninguna solicitud ni sus categorias, y la web no cambia.
-- Se corre a mano como postgres, entera; se puede repetir.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER POLICY prc_insert ON public.purchase_request_categories
  WITH CHECK (
    (SELECT auth.uid()) IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.purchase_requests pr
                 WHERE pr.id = purchase_request_categories.request_id AND pr.buyer_id = (SELECT auth.uid()))
  );

GRANT INSERT ON public.purchase_request_categories TO anon, authenticated;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231007100';

COMMIT;
