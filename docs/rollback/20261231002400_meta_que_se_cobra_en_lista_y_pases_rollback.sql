-- Reversión de 20261231002400_meta_que_se_cobra_en_lista_y_pases.sql.
--
-- «Mis tarjetas» y los pases dejan de recibir la meta que se le cobra a cada tarjeta, y vuelven a enseñar la vigente. La web nueva
-- sigue funcionando: cuando la llave falta, cuenta con la vigente. El detalle de la tarjeta y el canje no cambian.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transacción. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Si alguna cambió después, aquí se perdería ese cambio.
DO $antes$
DECLARE
  v     RECORD;
  v_md5 TEXT;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.loyalty_mis_tarjetas()',          'f60553bf143142159ad3c04ab0010c30', '38797056521d52ec5140582c3c517a6a'),
      ('public.wallet_snapshot_membresia(uuid)', '73f6a51cc98ad08917353569eb2c7e6b', '062927cd5fa554bb1be848a13b7299c5')
    ) t(funcion, cuerpo, de_antes)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS DISTINCT FROM v.cuerpo AND v_md5 IS DISTINCT FROM v.de_antes THEN
      RAISE EXCEPTION 'El cuerpo vivo de % no es el que dejó la migración (md5 %). No se revierte nada.', v.funcion, coalesce(v_md5, 'no está');
    END IF;
  END LOOP;
END
$antes$;

-- Los cuerpos de 20261020120000, tal cual.
create or replace function public.loyalty_mis_tarjetas()
returns jsonb language sql stable security definer
set search_path = public, pg_temp as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'public_id', m.public_id, 'status', m.status,
      'sellos_disponibles', m.sellos_disponibles, 'sellos_totales', m.sellos_totales,
      'premios_canjeados', m.premios_canjeados, 'created_at', m.created_at,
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

create or replace function public.wallet_snapshot_membresia(p_membership_id uuid)
returns jsonb language sql stable security definer
set search_path = public, pg_temp as $fn$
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

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231002400';

COMMIT;
