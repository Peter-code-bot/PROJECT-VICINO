-- Reversión de 20261225000100_alta_y_avisos_por_mi_perfil: la app vuelve a leer estas columnas de la tabla profiles.
--
-- La web que llama a mi_perfil funciona igual con y sin esto. Hace falta antes de volver a publicar una web anterior.
-- No toca perfiles, políticas ni el permiso de escribir. Se aplica a mano y entera.

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT SELECT (intereses, notification_preferences, has_seen_onboarding, alta_vendedor_paso, onboarding_camino,
  onboarding_paso, onboarding_revision) ON public.profiles TO authenticated;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261225000100';
COMMIT;
