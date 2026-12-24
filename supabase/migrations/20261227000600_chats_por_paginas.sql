-- La lista de chats, de treinta en treinta.
--
--   mis_chats           los chats de quien pregunta, del más nuevo al más viejo, con lo que enseña cada renglón: las dos
--                       personas, la publicación y el último mensaje. La primera página trae los treinta leídos más
--                       recientes y, además, todo lo que está sin leer, por viejo que sea. `siguiente` dice desde dónde
--                       sigue la otra; es null cuando ya no hay más.
--   mis_chats_sin_leer  de los chats que se ven en esa lista, cuántos tienen algo sin leer y cuántos mensajes son, para
--                       el globo: es la suma de los números de los renglones.
--
-- Entre una página y otra puede llegar un mensaje, y su chat pasa a ser el más nuevo. Por eso la siguiente no se pide por
-- número: se pide desde el último chat que salió (su fecha y su id) y trae también los que se movieron desde entonces. Así
-- ninguno se queda en medio. Si uno de esos ya estaba, quien junta las páginas se queda con la copia que llegó.
--
-- Las dos leen con los permisos de quien pregunta (SECURITY INVOKER): qué se ve lo siguen decidiendo las reglas de chats,
-- messages, profiles y products_services.
--
-- Orden con la web: da igual. Sin las funciones, la web nueva trae la lista entera; la de antes no las usa.
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica. Se puede repetir.
-- Reversión: docs/rollback/20261227000600_chats_por_paginas_rollback.sql. Prueba: scripts/test-chats-por-paginas-sql.ts.

SET LOCAL lock_timeout = '5s';

-- FRENO. Las dos son nuevas: si ese nombre ya es de otra función, se detiene sin aplicar nada.
DO $freno$
DECLARE
  v_otra text;
BEGIN
  SELECT p.oid::regprocedure::text INTO v_otra
    FROM pg_catalog.pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('mis_chats', 'mis_chats_sin_leer')
     AND (p.proname, md5(replace(p.prosrc, chr(13), ''))) NOT IN (
       ('mis_chats', '1f943a4fc88c007fad900717cb31defc'), ('mis_chats_sin_leer', '46964790fb27f013b302f6cb1f34fead'))
   LIMIT 1;
  IF v_otra IS NOT NULL THEN
    RAISE EXCEPTION 'chats por páginas: % ya existe y no es la de esta migración. No se aplica nada.', v_otra;
  END IF;
END
$freno$;

-- Los chats de cada lado, en el orden de la lista.
CREATE INDEX IF NOT EXISTS idx_chats_comprador_recientes ON public.chats (comprador_id, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_chats_vendedor_recientes ON public.chats (vendedor_id, updated_at DESC, id DESC);
-- Lo que va siempre en la primera página. Son pocos: lo leído no entra.
CREATE INDEX IF NOT EXISTS idx_chats_comprador_pendientes ON public.chats (comprador_id)
  WHERE no_leidos_comprador > 0 OR updated_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_chats_vendedor_pendientes ON public.chats (vendedor_id)
  WHERE no_leidos_vendedor > 0 OR updated_at IS NULL;

CREATE OR REPLACE FUNCTION public.mis_chats(
  p_limite      integer     DEFAULT 30,
  p_antes_de    timestamptz DEFAULT NULL,
  p_antes_de_id uuid        DEFAULT NULL,
  p_desde       timestamptz DEFAULT NULL,
  p_clientes    uuid[]      DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $mis_chats$
  WITH pedido AS (
    -- Sin p_antes_de, desde el principio. El corte se calcula aquí, y no en cada comparación, para que entre por el índice.
    SELECT least(greatest(coalesce(p_limite, 30), 1), 1000) AS cuantos,
           coalesce(p_antes_de, 'infinity') AS antes_de,
           coalesce(p_antes_de_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff') AS antes_de_id
  ), compras AS NOT MATERIALIZED (
    -- Los de cada lado, con las marcas de quien pregunta.
    SELECT c.id, c.updated_at, c.comprador_id, c.vendedor_id, c.ultimo_producto_id, c.no_leidos_comprador, c.no_leidos_vendedor,
           c.oculto_para_comprador, c.oculto_para_vendedor, c.no_leidos_comprador > 0 AS sin_leer, c.deleted_at_comprador AS borrado_en
      FROM public.chats c
     WHERE c.comprador_id = (SELECT auth.uid()) AND c.oculto_para_comprador IS NOT TRUE
       AND p_clientes IS NULL
  ), ventas AS NOT MATERIALIZED (
    SELECT c.id, c.updated_at, c.comprador_id, c.vendedor_id, c.ultimo_producto_id, c.no_leidos_comprador, c.no_leidos_vendedor,
           c.oculto_para_comprador, c.oculto_para_vendedor, c.no_leidos_vendedor > 0 AS sin_leer, c.deleted_at_vendedor AS borrado_en
      FROM public.chats c
     WHERE c.vendedor_id = (SELECT auth.uid()) AND c.oculto_para_vendedor IS NOT TRUE
       AND c.comprador_id <> (SELECT auth.uid())
       AND (p_clientes IS NULL OR c.comprador_id = ANY (p_clientes))
  ), leidos AS (
    -- Cada lado se corta por su cuenta, para leer de su índice solo lo que hace falta. Uno de más: si sale, hay otra página.
    SELECT l.*, row_number() OVER (ORDER BY l.updated_at DESC, l.id DESC) AS lugar
      FROM (
        (SELECT * FROM compras c
          WHERE c.sin_leer IS NOT TRUE
            AND (c.updated_at, c.id) < ((SELECT p.antes_de FROM pedido p), (SELECT p.antes_de_id FROM pedido p))
          ORDER BY c.updated_at DESC, c.id DESC LIMIT (SELECT p.cuantos + 1 FROM pedido p))
        UNION ALL
        (SELECT * FROM ventas v
          WHERE v.sin_leer IS NOT TRUE
            AND (v.updated_at, v.id) < ((SELECT p.antes_de FROM pedido p), (SELECT p.antes_de_id FROM pedido p))
          ORDER BY v.updated_at DESC, v.id DESC LIMIT (SELECT p.cuantos + 1 FROM pedido p))
      ) l
     ORDER BY l.updated_at DESC, l.id DESC
     LIMIT (SELECT p.cuantos + 1 FROM pedido p)
  ), pagina AS (
    SELECT l.* FROM leidos l, pedido p WHERE l.lugar <= p.cuantos
    UNION ALL
    -- Con la primera, todo lo pendiente. También lo que no tiene fecha: no se podría seguir a partir de él.
    SELECT m.*, NULL FROM (SELECT * FROM compras UNION ALL SELECT * FROM ventas) m
     WHERE p_antes_de IS NULL AND (m.sin_leer OR m.updated_at IS NULL)
    UNION ALL
    -- Con las demás, lo que se movió desde la anterior.
    SELECT m.*, NULL FROM (SELECT * FROM compras UNION ALL SELECT * FROM ventas) m
     WHERE m.updated_at > p_desde AND m.updated_at > p_antes_de
  ), filas AS (
    SELECT c.id, c.updated_at, jsonb_build_object(
             'id', c.id,
             'updated_at', c.updated_at,
             'no_leidos_comprador', c.no_leidos_comprador,
             'no_leidos_vendedor', c.no_leidos_vendedor,
             'oculto_para_comprador', c.oculto_para_comprador,
             'oculto_para_vendedor', c.oculto_para_vendedor,
             'comprador', (SELECT to_jsonb(q) FROM (
                 SELECT p.id, p.nombre, p.foto, p.es_vendedor, p.seller_type, p.nombre_negocio
                   FROM public.profiles p WHERE p.id = c.comprador_id) q),
             'vendedor', (SELECT to_jsonb(q) FROM (
                 SELECT p.id, p.nombre, p.foto, p.es_vendedor, p.seller_type, p.nombre_negocio
                   FROM public.profiles p WHERE p.id = c.vendedor_id) q),
             'ultimo_producto', (SELECT jsonb_build_object('titulo', s.titulo)
                                   FROM public.products_services s WHERE s.id = c.ultimo_producto_id),
             -- El último que puede leer, si es de después de que borrara el chat: lo de antes no viaja.
             'messages', (SELECT coalesce(jsonb_agg(to_jsonb(u)), '[]'::jsonb) FROM (
                 SELECT m.autor_id, m.texto, m.attachments, m.message_type, m.created_at
                   FROM public.messages m WHERE m.chat_id = c.id
                  ORDER BY m.created_at DESC, m.id DESC LIMIT 1) u
                WHERE c.borrado_en IS NULL OR u.created_at > c.borrado_en)
           ) AS fila
      FROM pagina c
  )
  SELECT jsonb_build_object(
    'de', (SELECT auth.uid()),
    'chats', (SELECT coalesce(jsonb_agg(f.fila ORDER BY f.updated_at DESC, f.id DESC), '[]'::jsonb) FROM filas f),
    -- `desde` lleva diez segundos de margen: un mensaje trae la hora en que empezó a guardarse, y uno que tarda puede
    -- aparecer con una hora anterior a la de lo último que ya salió.
    'siguiente', (SELECT jsonb_build_object('fecha', l.updated_at, 'id', l.id,
                           'desde', (SELECT greatest(p_desde, least(max(f.updated_at), now() - interval '10 seconds')) FROM filas f))
                    FROM leidos l, pedido p
                   WHERE l.lugar = p.cuantos AND EXISTS (SELECT 1 FROM leidos otro WHERE otro.lugar > p.cuantos))
  );
$mis_chats$;

COMMENT ON FUNCTION public.mis_chats(integer, timestamptz, uuid, timestamptz, uuid[]) IS
  'La lista de chats de quien pregunta, por páginas. Sin p_antes_de, la primera: los p_limite leídos más recientes y todo lo que está sin leer. Con lo que dijo `siguiente` (fecha, id y desde), la que sigue. p_clientes la deja en los chats donde les vende a esas personas.';

CREATE OR REPLACE FUNCTION public.mis_chats_sin_leer()
RETURNS TABLE (chats integer, mensajes integer)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $sin_leer$
  SELECT count(*)::integer, coalesce(sum(s.mensajes), 0)::integer
    FROM (
      SELECT c.no_leidos_comprador AS mensajes FROM public.chats c
       WHERE c.comprador_id = (SELECT auth.uid()) AND c.oculto_para_comprador IS NOT TRUE AND c.no_leidos_comprador > 0
      UNION ALL
      SELECT c.no_leidos_vendedor FROM public.chats c
       WHERE c.vendedor_id = (SELECT auth.uid()) AND c.oculto_para_vendedor IS NOT TRUE AND c.no_leidos_vendedor > 0
    ) s;
$sin_leer$;

COMMENT ON FUNCTION public.mis_chats_sin_leer() IS
  'De los chats que ve en su lista quien pregunta, cuántos tienen algo sin leer y cuántos mensajes son, sumando donde compra y donde vende.';

REVOKE ALL ON FUNCTION public.mis_chats(integer, timestamptz, uuid, timestamptz, uuid[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.mis_chats_sin_leer() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mis_chats(integer, timestamptz, uuid, timestamptz, uuid[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mis_chats_sin_leer() TO authenticated;

DO $verifica$
DECLARE
  v_funcion regprocedure;
  v_rol     text := current_setting('role');
  v_persona uuid;
  v_pagina  jsonb;
BEGIN
  FOREACH v_funcion IN ARRAY ARRAY[
    'public.mis_chats(integer,timestamptz,uuid,timestamptz,uuid[])', 'public.mis_chats_sin_leer()']::regprocedure[]
  LOOP
    IF (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = v_funcion)
       OR has_function_privilege('anon', v_funcion, 'EXECUTE')
       OR has_function_privilege('service_role', v_funcion, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', v_funcion, 'EXECUTE') THEN
      RAISE EXCEPTION 'chats por páginas: % quedó con permisos inesperados', v_funcion;
    END IF;
  END LOOP;

  -- Una lectura de verdad, con los permisos y las reglas de una persona que tiene chats. Si no contesta, no se aplica nada.
  SELECT c.comprador_id INTO v_persona FROM public.chats c WHERE c.oculto_para_comprador IS NOT TRUE LIMIT 1;
  IF v_persona IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_persona)::text, true),
            set_config('request.jwt.claim.sub', v_persona::text, true), set_config('role', 'authenticated', true);
    v_pagina := public.mis_chats();
    PERFORM s.mensajes FROM public.mis_chats_sin_leer() s;
    PERFORM set_config('role', v_rol, true), set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.sub', '', true);
    IF v_pagina ->> 'de' IS DISTINCT FROM v_persona::text OR v_pagina -> 'chats' = '[]'::jsonb THEN
      RAISE EXCEPTION 'chats por páginas: la lista no contestó lo que debía';
    END IF;
  END IF;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
