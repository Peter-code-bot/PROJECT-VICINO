-- Reversión de 20261228000400_dias_de_atencion.sql: quita la regla, y se vuelve a agendar cualquier día.
-- Los días que eligió cada quien se quedan en products_services.appointment_days: la web de antes no los lee, y la
-- nueva los sigue enseñando. Aplicar otra vez la migración los vuelve a hacer valer. Se puede correr dos veces.
--
-- Para quitar también la columna, con lo que eligió cada quien, que no se recupera:
--   ALTER TABLE public.products_services DROP COLUMN appointment_days;

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP POLICY IF EXISTS "Citas en dias de atencion" ON public.appointments;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261228000400';

COMMIT;
