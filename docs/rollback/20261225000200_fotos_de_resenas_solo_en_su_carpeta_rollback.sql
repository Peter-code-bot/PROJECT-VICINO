-- Reversión de 20261225000200_fotos_de_resenas_solo_en_su_carpeta. Se aplica a mano y entera.
--
-- En producción las dos políticas ya estaban antes de la migración, así que se quedan: solo se quita su fila del
-- historial. No se devuelve la regla vieja del repo, que dejaba subir a la carpeta de otra persona.
BEGIN;
SET LOCAL lock_timeout = '5s';

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261225000200';
COMMIT;
