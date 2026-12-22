-- Ampliación del catálogo de productos, servicios y comunidades.
-- Conserva los 42 IDs vigentes, las asignaciones históricas y la jerarquía Mayoreo.
-- La transacción la pone quien aplica la migración.
DO $catalogo$
DECLARE
  nuevos jsonb := '[
    ["abarrotes", "Abarrotes y Despensa", "ShoppingBasket"],
    ["flores", "Flores", "Flower2"],
    ["calzado", "Calzado", "Footprints"],
    ["videojuegos-consolas", "Videojuegos y Consolas", "Gamepad2"],
    ["bicicletas-movilidad", "Bicicletas y Movilidad Personal", "Bike"],
    ["instrumentos-musicales", "Instrumentos Musicales", "Music2"],
    ["materiales-construccion-menudeo", "Materiales de Construcción", "BrickWall"],
    ["productos-limpieza", "Productos de Limpieza", "SprayCan"],
    ["autopartes-accesorios", "Autopartes y Accesorios", "Cog"],
    ["papeleria", "Papelería", "NotebookPen"],
    ["coleccionables", "Coleccionables", "Coins"],
    ["empaques-desechables", "Empaques y Desechables", "Package"],
    ["servicios-eventos", "Servicios para Eventos", "CalendarCheck"],
    ["servicios-automotrices", "Servicios Automotrices", "CarFront"],
    ["servicios-belleza", "Servicios de Belleza", "Scissors"],
    ["servicios-mascotas", "Servicios para Mascotas", "PawPrint"],
    ["servicios-profesionales", "Servicios Profesionales", "Briefcase"],
    ["reparacion-tecnologia", "Reparación de Tecnología", "MonitorCog"],
    ["construccion-remodelacion", "Construcción y Remodelación", "HardHat"],
    ["impresion-rotulacion", "Impresión y Rotulación", "Printer"],
    ["lavanderia-tintoreria", "Lavandería y Tintorería", "WashingMachine"],
    ["turismo-hospedaje", "Turismo y Hospedaje", "Hotel"],
    ["paqueteria-mensajeria", "Paquetería y Mensajería", "PackageCheck"],
    ["servicios-limpieza", "Servicios de Limpieza", "SprayCan"],
    ["jardineria-paisajismo", "Jardinería y Paisajismo", "Shovel"],
    ["marketing-publicidad", "Marketing y Publicidad", "Megaphone"],
    ["cuidado-personas", "Cuidado de Personas", "HandHeart"],
    ["costura-confeccion", "Costura y Confección", "Scissors"],
    ["otros-servicios", "Otros Servicios", "MoreHorizontal"]
  ]';
  anteriores text[] := ARRAY[
    'comida', 'postres', 'ropa', 'joyeria', 'tecnologia', 'hogar', 'electrodomesticos',
    'belleza', 'salud', 'deportes', 'mascotas', 'bebes', 'vehiculos', 'libros',
    'juguetes', 'arte', 'regalos', 'muebles', 'herramientas', 'servicios-hogar',
    'educacion', 'deportes-aventura', 'eventos', 'entretenimiento', 'transporte',
    'diseno-tech', 'salud-terapias', 'fotografia', 'inmuebles', 'proveedores-mayoreo',
    'empleos', 'otros'
  ];
  hijas text[] := ARRAY[
    'alimentos-mayoreo', 'ropa-mayoreo', 'tecnologia-mayoreo', 'materiales-construccion',
    'limpieza-mayoreo', 'papeleria-mayoreo', 'cosmeticos-mayoreo', 'insumos-restaurantes',
    'materias-primas', 'otros-mayoreo'
  ];
BEGIN
  LOCK TABLE public.categories, public.community_categories, public.pagos_categorias
    IN SHARE ROW EXCLUSIVE MODE;

  -- Validar el catálogo conocido antes de modificarlo; no reparar divergencias
  -- de datos de forma automática.
  IF (SELECT count(*) FROM public.categories WHERE activo AND parent_id IS NULL
      AND slug = ANY(anteriores)) <> 32
     OR (SELECT count(*) FROM public.categories h
         JOIN public.categories p ON p.id = h.parent_id
         WHERE h.activo AND h.slug = ANY(hijas) AND p.slug = 'proveedores-mayoreo') <> 10
     OR (SELECT count(*) FROM public.community_categories cc
         JOIN public.categories c ON c.id = cc.source_category_id
         WHERE cc.activo AND cc.id = c.slug AND c.slug = ANY(anteriores)) <> 32
     OR NOT EXISTS (SELECT 1 FROM public.community_categories
                    WHERE id = 'comunidad-vecinal' AND activo AND source_category_id IS NULL)
  THEN
    RAISE EXCEPTION 'El catálogo anterior no coincide con los 32 principales, 10 hijas y 33 categorías de comunidad esperados';
  END IF;

  -- El contrato de pagos es denegación por defecto sin una fila permitida.
  IF EXISTS (SELECT 1 FROM public.pagos_categorias p
             JOIN jsonb_array_elements(nuevos) AS n ON p.slug = n->>0
             WHERE p.permitida)
  THEN
    RAISE EXCEPTION 'Un slug nuevo tiene habilitado el pago protegido';
  END IF;

  -- Sólo se modifica el nombre visible. Servicios profesionales vuelve como
  -- nuevo slug: la migración de abril de 2026 remapeó sus publicaciones previas.
  UPDATE public.categories c SET nombre = v.nombre
  FROM (VALUES
    ('libros', 'Libros'),
    ('herramientas', 'Ferretería y Herramientas'),
    ('diseno-tech', 'Diseño y Tecnología'),
    ('otros', 'Otros Productos'),
    ('materiales-construccion', 'Materiales de Construcción al Mayoreo')
  ) AS v(slug, nombre) WHERE c.slug = v.slug;

  INSERT INTO public.categories (slug, nombre, icono, orden, activo)
  SELECT n->>0, n->>1, n->>2, 32 + pos::integer, true
  FROM jsonb_array_elements(nuevos) WITH ORDINALITY AS v(n, pos)
  ON CONFLICT (slug) DO UPDATE SET activo = true
  WHERE categories.parent_id IS NULL
    AND categories.nombre = EXCLUDED.nombre
    AND categories.icono = EXCLUDED.icono
    AND categories.orden = EXCLUDED.orden;

  -- El identificador de comunidad sigue siendo el slug y usa el mismo UUID de
  -- origen. El caso genérico 'otros' conserva el significado en comunidades.
  UPDATE public.community_categories cc SET nombre = c.nombre
  FROM public.categories c
  WHERE cc.id = c.slug AND cc.source_category_id = c.id
    AND c.slug IN ('libros', 'herramientas', 'diseno-tech');

  INSERT INTO public.community_categories (id, nombre, source_category_id, activo)
  SELECT c.slug, c.nombre, c.id, true
  FROM public.categories c
  JOIN jsonb_array_elements(nuevos) AS n ON c.slug = n->>0
  ON CONFLICT (id) DO UPDATE SET activo = true
  WHERE community_categories.source_category_id = EXCLUDED.source_category_id
    AND community_categories.nombre = EXCLUDED.nombre;

  IF (SELECT count(*) FROM public.categories WHERE activo AND parent_id IS NULL) <> 61
     OR (SELECT count(*) FROM public.categories WHERE activo AND parent_id IS NOT NULL) <> 10
     OR (SELECT count(*) FROM public.community_categories WHERE activo) <> 62
     OR (SELECT count(*) FROM public.categories c
         JOIN jsonb_array_elements(nuevos) WITH ORDINALITY AS v(n, pos)
           ON c.slug = n->>0
         JOIN public.community_categories cc ON cc.id = c.slug AND cc.source_category_id = c.id
         WHERE c.activo AND c.parent_id IS NULL AND c.nombre = n->>1
           AND c.icono = n->>2 AND c.orden = 32 + pos::integer AND cc.activo AND cc.nombre = c.nombre) <> 29
  THEN
    RAISE EXCEPTION 'No se alcanzó el catálogo de 61 principales, 10 hijas y 62 categorías de comunidad';
  END IF;
END
$catalogo$;
