-- Reversion de 20261231004300_una_verificacion_abierta_por_persona.sql.
-- Quita el disparador y su funcion. No toca ninguna solicitud. La web no cambia: ese aviso deja de salir.
-- Se corre a mano como postgres, entera; se puede repetir.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS una_verificacion_abierta_trg ON public.seller_verification;
DROP FUNCTION IF EXISTS vicino_guard.una_verificacion_abierta();

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231004300';

COMMIT;
