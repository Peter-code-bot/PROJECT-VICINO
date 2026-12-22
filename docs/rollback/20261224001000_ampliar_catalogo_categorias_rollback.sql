-- Reversión de 20261224001000_ampliar_catalogo_categorias.sql.
-- Desactiva únicamente los nuevos slugs; conserva IDs y todas las referencias.
-- Las filas inactivas permanecen para permitir reactivar los mismos IDs.
-- Ejecutar como postgres, tras coordinar la reversión de la aplicación.
BEGIN;

LOCK TABLE public.categories, public.community_categories IN SHARE ROW EXCLUSIVE MODE;

UPDATE public.community_categories SET activo = false
WHERE id IN (
  'abarrotes', 'flores', 'calzado', 'videojuegos-consolas', 'bicicletas-movilidad',
  'instrumentos-musicales', 'materiales-construccion-menudeo', 'productos-limpieza',
  'autopartes-accesorios', 'papeleria', 'coleccionables', 'empaques-desechables',
  'servicios-eventos', 'servicios-automotrices', 'servicios-belleza', 'servicios-mascotas',
  'servicios-profesionales', 'reparacion-tecnologia', 'construccion-remodelacion',
  'impresion-rotulacion', 'lavanderia-tintoreria', 'turismo-hospedaje', 'paqueteria-mensajeria',
  'servicios-limpieza', 'jardineria-paisajismo', 'marketing-publicidad',
  'cuidado-personas', 'costura-confeccion', 'otros-servicios'
);

UPDATE public.categories SET activo = false
WHERE slug IN (
  'abarrotes', 'flores', 'calzado', 'videojuegos-consolas', 'bicicletas-movilidad',
  'instrumentos-musicales', 'materiales-construccion-menudeo', 'productos-limpieza',
  'autopartes-accesorios', 'papeleria', 'coleccionables', 'empaques-desechables',
  'servicios-eventos', 'servicios-automotrices', 'servicios-belleza', 'servicios-mascotas',
  'servicios-profesionales', 'reparacion-tecnologia', 'construccion-remodelacion',
  'impresion-rotulacion', 'lavanderia-tintoreria', 'turismo-hospedaje', 'paqueteria-mensajeria',
  'servicios-limpieza', 'jardineria-paisajismo', 'marketing-publicidad',
  'cuidado-personas', 'costura-confeccion', 'otros-servicios'
);

UPDATE public.categories c SET nombre = v.nombre
FROM (VALUES
  ('libros', 'Libros y Papelería'),
  ('herramientas', 'Herramientas'),
  ('diseno-tech', 'Diseño y Tech'),
  ('otros', 'Otros'),
  ('materiales-construccion', 'Materiales de construcción')
) AS v(slug, nombre) WHERE c.slug = v.slug;

UPDATE public.community_categories cc SET nombre = c.nombre
FROM public.categories c
WHERE cc.id = c.slug AND cc.source_category_id = c.id
  AND c.slug IN ('libros', 'herramientas', 'diseno-tech');

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261224001000';

COMMIT;
