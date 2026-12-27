-- Reversión de 20261231000100_solicitudes_para_quien_oferto.sql.
-- Quien ofertó deja de ver la solicitud cuando se cierra o vence, y ya no se le avisa. La web sigue funcionando: el
-- formulario de «Volver a pedir» se abre sin la zona. Los avisos que ya salieron se quedan en la campana, pero abren una
-- solicitud que esas personas ya no pueden ver. No toca ninguna solicitud ni oferta.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS on_request_closed_notify ON public.purchase_requests;
DROP POLICY IF EXISTS prc_select_oferte ON public.purchase_request_categories;
DROP POLICY IF EXISTS purchase_requests_select_oferte ON public.purchase_requests;
DROP FUNCTION IF EXISTS public.notify_request_closed();
DROP FUNCTION IF EXISTS public.zona_de_mi_solicitud(uuid);
DROP FUNCTION IF EXISTS vicino_guard.solicitudes_que_oferte();
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231000100';
NOTIFY pgrst, 'reload schema';

COMMIT;
