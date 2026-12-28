-- Comunidades: leer una publicacion sigue la misma regla que puedo_ver_publicacion (20261231002200).
--
--   comunidades_publicas_ids    sin ser miembro, las comunidades publicas cuyo muro abre quien pregunta. Es de donde la regla de
--                               lectura de community_posts saca que comunidades publicas se leen.
--
-- Las fotos y los videos de community-media ya preguntan por puedo_ver_publicacion y comunidad_ve_eventos (20261223230000): siguen esa
-- regla sin tocar nada.
--
-- Que NO cambia: la firma, los permisos, la regla de lectura ni ninguna fila. Tampoco lo que ven los miembros, ni una comunidad
-- publica sin nadie al mando.
--
-- COSTO. La regla la llama una vez por consulta, no por fila, y dentro los bloqueos se leen una sola vez.
--
-- ORDEN CON LA WEB: ninguno. La pagina de la comunidad ya no abre en ese caso.
--
-- FRENO. Tiene que ser la revisada (20260912230000), o la de este archivo.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231005100_comunidades_leer_con_la_misma_regla_rollback.sql
-- Prueba: scripts/test-comunidades-leer-con-la-misma-regla-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.comunidades_publicas_ids()'));
BEGIN
  IF v_md5 IS NULL OR v_md5 NOT IN ('60787e9a0d1d7c9f55659f0ec13e7afe', 'd1172c662cac0a4a3aea01475f4c8bef') THEN
    RAISE EXCEPTION 'FRENO: public.comunidades_publicas_ids() no es la revisada (md5 %). No se aplica nada.', coalesce(v_md5, 'no esta');
  END IF;
END
$freno$;

-- Cuerpo de 20260912230000, con la regla del muro. Sin nadie al mando no hay con quien tener un bloqueo.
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
     and c.es_privada = false
     and (c.owner_id is null or c.owner_id <> all ((select vicino_guard.bloqueados_conmigo())::uuid[]));
$function$;

COMMENT ON FUNCTION public.comunidades_publicas_ids() IS
  'Ids de las comunidades publicas y vivas cuyo muro abre quien llama: sin bloqueo, en ningun sentido, con quien la administra. La misma regla que puedo_ver_publicacion para quien no es miembro. Existe para que la policy de community_posts lo resuelva UNA vez por consulta (SubPlan hasheado), igual que mis_comunidades_ids() resuelve la pertenencia.';

DO $verifica$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = 'public.comunidades_publicas_ids()'::regprocedure AND p.prosecdef AND p.proconfig IS NOT NULL
                    AND p.proowner = (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = 'public.user_blocks'::regclass))
     OR has_function_privilege('anon', 'public.comunidades_publicas_ids()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.comunidades_publicas_ids()', 'EXECUTE') THEN
    RAISE EXCEPTION 'comunidades_publicas_ids no quedo como debe. No se aplica nada.';
  END IF;
END
$verifica$;
