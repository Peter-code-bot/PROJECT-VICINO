-- Reversión de 20261228000100_cuatro_categorias_de_servicio.sql.
-- Antes hay que publicar una web que ya no las ofrezca pero las siga conociendo (hidden_in_form en
-- packages/shared/src/constants/categories.ts): las publicaciones y comunidades que ya las usan siguen abriendo.
-- Las filas no se quitan, porque puede haber quien las use: quedan inactivas. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

UPDATE public.community_categories SET activo = false
 WHERE id IN ('servicios-belleza', 'servicios-automotriz', 'servicios-mascotas', 'profesionistas');
UPDATE public.categories SET activo = false
 WHERE slug IN ('servicios-belleza', 'servicios-automotriz', 'servicios-mascotas', 'profesionistas');
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261228000100';

COMMIT;
