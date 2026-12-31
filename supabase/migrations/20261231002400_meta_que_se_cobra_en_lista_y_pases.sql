-- Lealtad: «Mis tarjetas» y los pases de Apple y Google reciben tambien la meta que se le cobra a cada tarjeta.
--
-- Subir la meta de un programa no le sube el premio a quien ya tenia tarjeta: se le cobra la que acepto (loyalty_meta_canje). El
-- detalle de la tarjeta ya la trae en `meta_canje`; ahora la traen, con el mismo nombre:
--
--   loyalty_mis_tarjetas()             cada tarjeta de la lista
--   wallet_snapshot_membresia(uuid)    lo que se copia a un pase; la usan tambien wallet_pase_preparar y loyalty_mi_tarjeta
--
-- Las dos devuelven un jsonb: solo ganan una llave. `program.meta_sellos` se queda igual, con la meta vigente.
--
-- ORDEN CON LA WEB: da igual. La de antes ignora la llave nueva, y la de despues, si falta, cuenta con la meta vigente, como hasta
-- ahora. Un pase ya guardado se pone al dia con su siguiente sello, canje o cambio del programa.
--
-- FRENO. Las dos tienen que ser las de 20261020120000, o ser ya estas.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231002400_meta_que_se_cobra_en_lista_y_pases_rollback.sql.
-- Prueba: scripts/test-lealtad-sql.ts.

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     RECORD;
  v_md5 TEXT;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.loyalty_mis_tarjetas()',          '38797056521d52ec5140582c3c517a6a', 'f60553bf143142159ad3c04ab0010c30'),
      ('public.wallet_snapshot_membresia(uuid)', '062927cd5fa554bb1be848a13b7299c5', '73f6a51cc98ad08917353569eb2c7e6b'),
      -- Esta no cambia: es la que decide cuanto se cobra.
      ('public.loyalty_meta_canje(public.loyalty_programs,public.loyalty_memberships)', 'c05bc0d00874f9912da5598b71dc3523', 'c05bc0d00874f9912da5598b71dc3523')
    ) t(funcion, vigente, nueva)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS DISTINCT FROM v.vigente AND v_md5 IS DISTINCT FROM v.nueva THEN
      RAISE EXCEPTION 'lealtad: el cuerpo vivo de % no es el revisado (md5 %). No se aplica nada.', v.funcion, coalesce(v_md5, 'no esta');
    END IF;
  END LOOP;
END
$freno$;

CREATE OR REPLACE FUNCTION public.loyalty_mis_tarjetas()
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'public_id', m.public_id, 'status', m.status,
      'sellos_disponibles', m.sellos_disponibles, 'sellos_totales', m.sellos_totales,
      'premios_canjeados', m.premios_canjeados, 'created_at', m.created_at,
      'meta_canje', public.loyalty_meta_canje(p, m),
      'program', jsonb_build_object('id', p.id, 'nombre', p.nombre, 'premio', p.premio,
        'meta_sellos', p.meta_sellos, 'color', p.color, 'plantilla', p.plantilla, 'status', p.status),
      'negocio', jsonb_build_object('id', s.id,
        'nombre', public.profile_public_name(s.nombre, s.es_vendedor, s.seller_type, s.nombre_negocio),
        'foto', s.foto)
    ) order by m.created_at desc), '[]'::jsonb)
  from public.loyalty_memberships m
  join public.loyalty_programs p on p.id = m.program_id
  join public.profiles s on s.id = p.seller_id
  where m.customer_profile_id = (select auth.uid()) and p.status <> 'archivado';
$fn$;

CREATE OR REPLACE FUNCTION public.wallet_snapshot_membresia(p_membership_id UUID)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  select jsonb_build_object(
    'membership', jsonb_build_object(
      'id', m.id, 'public_id', m.public_id, 'status', m.status,
      'sellos_disponibles', m.sellos_disponibles, 'sellos_totales', m.sellos_totales,
      'premios_canjeados', m.premios_canjeados, 'wallet_version', m.wallet_version,
      'version_aceptada', m.version_aceptada, 'created_at', m.created_at),
    'program', jsonb_build_object(
      'id', p.id, 'nombre', p.nombre, 'premio', p.premio, 'meta_sellos', p.meta_sellos,
      'condiciones', p.condiciones, 'color', p.color, 'plantilla', p.plantilla,
      'status', p.status, 'version_actual', p.version_actual),
    'meta_canje', public.loyalty_meta_canje(p, m),
    'cliente', jsonb_build_object('id', c.id, 'nombre', public.loyalty_nombre_corto(c.nombre)),
    'negocio', jsonb_build_object(
      'id', s.id,
      'nombre', public.profile_public_name(s.nombre, s.es_vendedor, s.seller_type, s.nombre_negocio),
      'foto', s.foto))
  from public.loyalty_memberships m
  join public.loyalty_programs p on p.id = m.program_id
  join public.profiles c on c.id = m.customer_profile_id
  join public.profiles s on s.id = p.seller_id
  where m.id = p_membership_id;
$fn$;

-- Reemplazar conserva los permisos; se repiten para que se lean aqui.
REVOKE ALL ON FUNCTION public.loyalty_mis_tarjetas()           FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.wallet_snapshot_membresia(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.loyalty_mis_tarjetas()           TO authenticated;
GRANT EXECUTE ON FUNCTION public.wallet_snapshot_membresia(UUID) TO service_role;

-- Lo que tiene que quedar. Si algo no cuadra, no se aplica nada.
DO $verify$
DECLARE
  v RECORD;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.loyalty_mis_tarjetas()',          'f60553bf143142159ad3c04ab0010c30', true),
      ('public.wallet_snapshot_membresia(uuid)', '73f6a51cc98ad08917353569eb2c7e6b', false)
    ) t(funcion, cuerpo, con_sesion)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = to_regprocedure(v.funcion) AND p.prosecdef AND p.provolatile = 's'
                      AND md5(replace(p.prosrc, chr(13), '')) = v.cuerpo AND p.proconfig @> ARRAY['search_path=""']) THEN
      RAISE EXCEPTION '%: no quedo como se esperaba', v.funcion;
    END IF;
    IF has_function_privilege('anon', v.funcion, 'EXECUTE')
       OR has_function_privilege('authenticated', v.funcion, 'EXECUTE') <> v.con_sesion THEN
      RAISE EXCEPTION '%: permisos inesperados', v.funcion;
    END IF;
  END LOOP;
END
$verify$;
