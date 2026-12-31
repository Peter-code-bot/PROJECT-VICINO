-- Reversión de 20261231003700_bitacora_cuentas_de_redes.sql.
-- Conectar, pausar o reactivar una cuenta de Instagram o Messenger deja de anotarse. Los renglones ya escritos se quedan. La
-- web funciona igual sin ella.
-- Se corre entera, a mano, como postgres. Se puede correr dos veces.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS trg_canales_meta_anota_conectar ON public.canales_meta;
DROP TRIGGER IF EXISTS trg_canales_meta_anota_estado ON public.canales_meta;
DROP FUNCTION IF EXISTS vicino_guard.anota_cuenta_de_redes();
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231003700';

COMMIT;
