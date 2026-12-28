-- Cuatro categorías de servicio: Belleza y Cuidado Personal, Servicio Automotriz, Servicios para Mascotas y
-- Profesionistas. Van en las dos listas: la de las publicaciones y la de las comunidades.
--
-- Solo agrega filas. Ninguna publicación ni comunidad cambia de categoría, y ningún permiso cambia.
--
-- ORDEN CON LA WEB: primero esta migración y después la web que las ofrece. La web anterior no las enseña, así que con
-- la base nueva sigue igual. Al revés, publicar en una de ellas guarda la publicación y pide elegir otra categoría.
-- Los nombres e iconos son los de packages/shared/src/constants/categories.ts: si uno cambia, cambian los dos.
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261228000100_cuatro_categorias_de_servicio_rollback.sql
-- Prueba: scripts/test-cuatro-categorias-de-servicio-sql.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. Si uno de estos slugs ya es de otra categoría, no se pisa.
DO $freno$
DECLARE
  v_otras text := (SELECT string_agg(format('%s (%s)', c.slug, c.nombre), ', ' ORDER BY c.slug) FROM public.categories c
                    WHERE c.slug IN ('servicios-belleza', 'servicios-automotriz', 'servicios-mascotas', 'profesionistas')
                      AND (c.slug, c.nombre) NOT IN (
                        ('servicios-belleza', 'Belleza y Cuidado Personal'),
                        ('servicios-automotriz', 'Servicio Automotriz'),
                        ('servicios-mascotas', 'Servicios para Mascotas'),
                        ('profesionistas', 'Profesionistas')));
BEGIN
  IF v_otras IS NOT NULL THEN
    RAISE EXCEPTION 'FRENO: ya hay otra categoría con ese slug: %. No se aplica nada.', v_otras;
  END IF;
END
$freno$;

-- Si ya están pero inactivas (después de una reversión), se vuelven a activar.
INSERT INTO public.categories AS c (nombre, slug, icono, orden, activo) VALUES
  ('Belleza y Cuidado Personal', 'servicios-belleza', 'Scissors', 33, true),
  ('Servicio Automotriz', 'servicios-automotriz', 'CarFront', 34, true),
  ('Servicios para Mascotas', 'servicios-mascotas', 'Dog', 35, true),
  ('Profesionistas', 'profesionistas', 'Scale', 36, true)
ON CONFLICT (slug) DO UPDATE SET activo = true WHERE NOT c.activo;

INSERT INTO public.community_categories AS cc (id, nombre, source_category_id)
SELECT c.slug, c.nombre, c.id FROM public.categories c
 WHERE c.slug IN ('servicios-belleza', 'servicios-automotriz', 'servicios-mascotas', 'profesionistas')
ON CONFLICT (id) DO UPDATE SET activo = true WHERE NOT cc.activo;

DO $verifica$
BEGIN
  IF (SELECT count(*) FROM public.categories c
        JOIN public.community_categories cc ON cc.id = c.slug AND cc.source_category_id = c.id AND cc.activo
       WHERE c.activo
         AND c.slug IN ('servicios-belleza', 'servicios-automotriz', 'servicios-mascotas', 'profesionistas')) <> 4 THEN
    RAISE EXCEPTION 'No quedaron activas las cuatro categorías en las dos listas';
  END IF;
END
$verifica$;
