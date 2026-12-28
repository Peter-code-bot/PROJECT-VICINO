-- Habilita Pago al recibir (B7, openspec/changes/2026-12-06-pago-al-recibir) para los
-- productos nuevos incorporados en 20261230001000_ampliar_catalogo_categorias.sql:
--   - 10 productos estandar con permitida = true:
--       * clase_plazo = 'comida' (perecederos: 30 min pago, 2 h reclamo): abarrotes, flores
--       * clase_plazo = 'general' (12 h pago, 24 h reclamo): calzado, papeleria,
--         productos-limpieza, empaques-desechables, autopartes-accesorios,
--         instrumentos-musicales, videojuegos-consolas, materiales-construccion-menudeo
--   - 2 productos registrados explicitamente con permitida = false (precedente vehiculos:
--     riesgo de disputas de autenticidad/defectos o ticket alto): bicicletas-movilidad, coleccionables
--   - Los 13 nuevos servicios quedan ausentes (denegacion por defecto, igual que el resto).
--
-- Nombre sin el infijo `_pagos_` para no alterar el descubrimiento de baseline en
-- scripts/pagos-sql/base.ts (t01-base.ts comprueba 30 filas tras 20261217090000).
-- Idempotente. Sin BEGIN/COMMIT: la transaccion la pone quien la aplica.
-- Reversion: docs/rollback/20261230004000_habilitar_pagos_nuevos_productos_rollback.sql
-- Prueba: scripts/test-habilitar-pagos-nuevos-productos-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_nuevos_productos constant text[] := ARRAY[
    'abarrotes', 'flores', 'calzado', 'papeleria', 'productos-limpieza',
    'empaques-desechables', 'autopartes-accesorios', 'instrumentos-musicales',
    'videojuegos-consolas', 'materiales-construccion-menudeo',
    'bicicletas-movilidad', 'coleccionables'
  ];
  v_faltantes integer;
  v_conflictos text;
BEGIN
  IF to_regclass('public.pagos_categorias') IS NULL THEN
    RAISE EXCEPTION 'FRENO: falta public.pagos_categorias (20261217090000 no aplicada).';
  END IF;

  SELECT count(*)::integer INTO v_faltantes
    FROM unnest(v_nuevos_productos) AS s(slug)
   WHERE NOT EXISTS (
     SELECT 1 FROM public.categories c
      WHERE c.slug = s.slug AND c.activo AND c.parent_id IS NULL
   );
  IF v_faltantes <> 0 THEN
    RAISE EXCEPTION 'FRENO: faltan % categorias de producto activas en public.categories (verifica 20261230001000).', v_faltantes;
  END IF;

  LOCK TABLE public.pagos_categorias IN SHARE ROW EXCLUSIVE MODE;

  SELECT string_agg(format('%s (%s/%s)', p.slug, p.permitida, p.clase_plazo), ', ' ORDER BY p.slug)
    INTO v_conflictos
    FROM public.pagos_categorias p
    JOIN (VALUES
      ('abarrotes',                       true,  'comida'),
      ('flores',                          true,  'comida'),
      ('calzado',                         true,  'general'),
      ('papeleria',                       true,  'general'),
      ('productos-limpieza',              true,  'general'),
      ('empaques-desechables',            true,  'general'),
      ('autopartes-accesorios',           true,  'general'),
      ('instrumentos-musicales',          true,  'general'),
      ('videojuegos-consolas',            true,  'general'),
      ('materiales-construccion-menudeo', true,  'general'),
      ('bicicletas-movilidad',            false, 'general'),
      ('coleccionables',                  false, 'general')
    ) AS e(slug, permitida, clase_plazo) ON e.slug = p.slug
   WHERE p.permitida IS DISTINCT FROM e.permitida
      OR p.clase_plazo IS DISTINCT FROM e.clase_plazo;

  IF v_conflictos IS NOT NULL THEN
    RAISE EXCEPTION 'FRENO: pagos_categorias ya tiene valores distintos para: %', v_conflictos;
  END IF;
END
$freno$;

INSERT INTO public.pagos_categorias (slug, permitida, clase_plazo) VALUES
  ('abarrotes',                       true,  'comida'),
  ('flores',                          true,  'comida'),
  ('calzado',                         true,  'general'),
  ('papeleria',                       true,  'general'),
  ('productos-limpieza',              true,  'general'),
  ('empaques-desechables',            true,  'general'),
  ('autopartes-accesorios',           true,  'general'),
  ('instrumentos-musicales',          true,  'general'),
  ('videojuegos-consolas',            true,  'general'),
  ('materiales-construccion-menudeo', true,  'general'),
  ('bicicletas-movilidad',            false, 'general'),
  ('coleccionables',                  false, 'general')
ON CONFLICT (slug) DO NOTHING;

DO $verifica$
DECLARE
  v_servicios constant text[] := ARRAY[
    'servicios-eventos', 'reparacion-tecnologia', 'construccion-remodelacion',
    'impresion-rotulacion', 'lavanderia-tintoreria', 'turismo-hospedaje',
    'paqueteria-mensajeria', 'servicios-limpieza', 'jardineria-paisajismo',
    'marketing-publicidad', 'cuidado-personas', 'costura-confeccion',
    'otros-servicios'
  ];
  v_rol text;
  v_ok integer;
BEGIN
  SELECT count(*)::integer INTO v_ok
    FROM public.pagos_categorias p
    JOIN (VALUES
      ('abarrotes',                       true,  'comida'),
      ('flores',                          true,  'comida'),
      ('calzado',                         true,  'general'),
      ('papeleria',                       true,  'general'),
      ('productos-limpieza',              true,  'general'),
      ('empaques-desechables',            true,  'general'),
      ('autopartes-accesorios',           true,  'general'),
      ('instrumentos-musicales',          true,  'general'),
      ('videojuegos-consolas',            true,  'general'),
      ('materiales-construccion-menudeo', true,  'general'),
      ('bicicletas-movilidad',            false, 'general'),
      ('coleccionables',                  false, 'general')
    ) AS e(slug, permitida, clase_plazo)
      ON e.slug = p.slug AND e.permitida = p.permitida AND e.clase_plazo = p.clase_plazo;

  IF v_ok <> 12 THEN
    RAISE EXCEPTION 'VERIFICA: solo % de 12 filas nuevas coinciden en pagos_categorias.', v_ok;
  END IF;

  IF EXISTS (SELECT 1 FROM public.pagos_categorias WHERE slug = ANY(v_servicios)) THEN
    RAISE EXCEPTION 'VERIFICA: una categoria de servicio nueva entro en pagos_categorias.';
  END IF;

  IF NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = 'public.pagos_categorias'::regclass) THEN
    RAISE EXCEPTION 'VERIFICA: pagos_categorias quedo sin RLS.';
  END IF;

  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_any_column_privilege(v_rol, 'public.pagos_categorias', 'SELECT')
       OR has_any_column_privilege(v_rol, 'public.pagos_categorias', 'INSERT')
       OR has_any_column_privilege(v_rol, 'public.pagos_categorias', 'UPDATE')
       OR has_table_privilege(v_rol, 'public.pagos_categorias', 'DELETE') THEN
      RAISE EXCEPTION 'VERIFICA: % tiene privilegios indebidos en pagos_categorias.', v_rol;
    END IF;
  END LOOP;

  IF NOT has_table_privilege('service_role', 'public.pagos_categorias', 'SELECT')
     OR has_any_column_privilege('service_role', 'public.pagos_categorias', 'INSERT')
     OR has_any_column_privilege('service_role', 'public.pagos_categorias', 'UPDATE')
     OR has_table_privilege('service_role', 'public.pagos_categorias', 'DELETE') THEN
    RAISE EXCEPTION 'VERIFICA: privilegios inesperados de service_role en pagos_categorias.';
  END IF;
END
$verifica$;
