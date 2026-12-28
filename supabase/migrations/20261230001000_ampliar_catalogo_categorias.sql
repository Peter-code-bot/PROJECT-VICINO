-- Ampliación del catálogo de productos, servicios y comunidades (reconciliado con 20261228000100).
-- Conserva los 46 IDs vigentes (32 originales + 4 de 20261228000100 + 10 hijas de Mayoreo),
-- las asignaciones históricas y la jerarquía Mayoreo.
--
-- ORDEN CON LA WEB: aplicar primero esta migración y después desplegar la web Fase 1
-- (los 25 nuevos slugs entran con hidden_in_form: true para resolver rutas/nombres/iconos sin
-- ofrecerlos aún en el formulario; Fase 2 los activa por separado). La web anterior sigue
-- operando con las 36 principales vigentes mientras tanto.
-- Se puede repetir (idempotente). Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261230001000_ampliar_catalogo_categorias_rollback.sql
-- Prueba: scripts/test-catalogo-categorias-sql.ts

SET LOCAL lock_timeout = '5s';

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
    'servicios-belleza', 'servicios-automotriz', 'servicios-mascotas', 'profesionistas',
    'educacion', 'deportes-aventura', 'eventos', 'entretenimiento', 'transporte',
    'diseno-tech', 'salud-terapias', 'fotografia', 'inmuebles', 'proveedores-mayoreo',
    'empleos', 'otros'
  ];
  hijas text[] := ARRAY[
    'alimentos-mayoreo', 'ropa-mayoreo', 'tecnologia-mayoreo', 'materiales-construccion',
    'limpieza-mayoreo', 'papeleria-mayoreo', 'cosmeticos-mayoreo', 'insumos-restaurantes',
    'materias-primas', 'otros-mayoreo'
  ];
  v_colisiones text;
  v_colisiones_comm text;
BEGIN
  LOCK TABLE public.categories, public.community_categories, public.pagos_categorias
    IN SHARE ROW EXCLUSIVE MODE;

  -- Validar el catálogo conocido antes de modificarlo; exige 20261228000100 ya aplicada.
  IF (SELECT count(*) FROM public.categories WHERE activo AND parent_id IS NULL
      AND slug = ANY(anteriores)) <> 36
     OR (SELECT count(*) FROM public.categories h
         JOIN public.categories p ON p.id = h.parent_id
         WHERE h.activo AND h.slug = ANY(hijas) AND p.slug = 'proveedores-mayoreo') <> 10
     OR (SELECT count(*) FROM public.community_categories cc
         JOIN public.categories c ON c.id = cc.source_category_id
         WHERE cc.activo AND cc.id = c.slug AND c.slug = ANY(anteriores)) <> 36
     OR NOT EXISTS (SELECT 1 FROM public.community_categories
                    WHERE id = 'comunidad-vecinal' AND activo AND source_category_id IS NULL)
  THEN
    RAISE EXCEPTION 'El catálogo anterior no coincide con las 36 principales, 10 hijas y 37 categorías de comunidad esperadas (verifica que 20261228000100 esté aplicada)';
  END IF;

  -- FRENO: si algún slug nuevo ya existe con otros atributos o padre, no se pisa.
  SELECT string_agg(format('%s (%s/%s/%s)', c.slug, c.nombre, c.icono, coalesce(c.orden::text, 'null')), ', ' ORDER BY c.slug)
    INTO v_colisiones
  FROM public.categories c
  JOIN jsonb_array_elements(nuevos) WITH ORDINALITY AS v(n, pos) ON c.slug = v.n->>0
  WHERE c.parent_id IS NOT NULL
     OR c.nombre IS DISTINCT FROM (v.n->>1)
     OR c.icono IS DISTINCT FROM (v.n->>2)
     OR c.orden IS DISTINCT FROM (36 + v.pos::integer);
  IF v_colisiones IS NOT NULL THEN
    RAISE EXCEPTION 'FRENO: ya existe otra categoría incompatible con alguno de los 25 slugs nuevos: %', v_colisiones;
  END IF;

  -- FRENO: también en community_categories antes de insertar o reactivar.
  SELECT string_agg(format('%s (%s)', cc.id, cc.nombre), ', ' ORDER BY cc.id)
    INTO v_colisiones_comm
  FROM public.community_categories cc
  JOIN jsonb_array_elements(nuevos) AS n ON cc.id = n->>0
  LEFT JOIN public.categories c ON c.slug = n->>0
  WHERE cc.nombre IS DISTINCT FROM (n->>1)
     OR cc.source_category_id IS DISTINCT FROM c.id;
  IF v_colisiones_comm IS NOT NULL THEN
    RAISE EXCEPTION 'FRENO: ya existe otra categoría de comunidad incompatible con alguno de los 25 slugs nuevos: %', v_colisiones_comm;
  END IF;

  -- El contrato de pagos es denegación por defecto sin una fila permitida.
  IF EXISTS (SELECT 1 FROM public.pagos_categorias p
             JOIN jsonb_array_elements(nuevos) AS n ON p.slug = n->>0
             WHERE p.permitida)
  THEN
    RAISE EXCEPTION 'Un slug nuevo tiene habilitado el pago protegido';
  END IF;

  -- Sólo se modifica el nombre visible conservando slug e ID.
  -- Las cuatro categorías de 20261228000100 se conservan sin cambios.
  UPDATE public.categories c SET nombre = v.nombre
  FROM (VALUES
    ('libros', 'Libros'),
    ('herramientas', 'Ferretería y Herramientas'),
    ('diseno-tech', 'Diseño y Tecnología'),
    ('otros', 'Otros Productos'),
    ('materiales-construccion', 'Materiales de Construcción al Mayoreo')
  ) AS v(slug, nombre) WHERE c.slug = v.slug;

  INSERT INTO public.categories (slug, nombre, icono, orden, activo)
  SELECT n->>0, n->>1, n->>2, 36 + pos::integer, true
  FROM jsonb_array_elements(nuevos) WITH ORDINALITY AS v(n, pos)
  ON CONFLICT (slug) DO UPDATE SET activo = true
  WHERE categories.parent_id IS NULL
    AND categories.nombre = EXCLUDED.nombre
    AND categories.icono = EXCLUDED.icono
    AND categories.orden = EXCLUDED.orden;

  -- El identificador de comunidad sigue siendo el slug y usa el mismo UUID de
  -- origen. El caso genérico 'otros' conserva la etiqueta 'Otros' en comunidades.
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
           AND c.icono = n->>2 AND c.orden = 36 + pos::integer AND cc.activo AND cc.nombre = c.nombre) <> 25
  THEN
    RAISE EXCEPTION 'No se alcanzó el catálogo de 61 principales, 10 hijas y 62 categorías de comunidad';
  END IF;
END
$catalogo$;
