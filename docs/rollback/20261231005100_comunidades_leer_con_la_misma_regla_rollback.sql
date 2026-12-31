-- Reversion de 20261231005100_comunidades_leer_con_la_misma_regla.sql.
-- Deja la funcion como estaba el 28-dic-2026. No toca ninguna comunidad, y la web no cambia.
-- Se corre a mano como postgres, entera; se puede repetir.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- La de 20260912230000.
create or replace function public.comunidades_publicas_ids()
returns setof uuid
language sql
stable
security definer
set search_path to ''
as $function$
  select c.id
    from public.communities c
   where c.is_hidden = false
     and c.archived_at is null
     and c.es_privada = false;
$function$;

comment on function public.comunidades_publicas_ids() is
  'Ids de las comunidades publicas y vivas. Existe para que la policy de community_posts deje leer el muro de una publica sin pertenecer resolviendolo UNA vez por consulta (SubPlan hasheado), igual que mis_comunidades_ids() resuelve la pertenencia.';

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231005100';

COMMIT;
