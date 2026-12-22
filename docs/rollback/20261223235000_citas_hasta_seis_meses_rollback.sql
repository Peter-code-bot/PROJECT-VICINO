-- Reversion de 20261223235000_citas_hasta_seis_meses: quita su politica y deja la regla de antes.
-- La hoja para agendar sigue ofreciendo de hoy a 180 dias. No toca ninguna cita guardada.
-- Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP POLICY IF EXISTS "Citas de hoy a 180 dias" ON public.appointments;

DELETE FROM supabase_migrations.schema_migrations
 WHERE version = '20261223235000';

COMMIT;
