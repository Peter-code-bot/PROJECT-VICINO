-- Una solicitud cerrada o vencida la sigue viendo quien ofertó en ella, y se le avisa cuando se cierra.
--
--   purchase_requests_select_oferte y prc_select_oferte
--       Quien ofertó lee esa solicitud y sus categorías en cualquier estado. No cambia lo demás: con la cuenta de quien
--       pidió oculta, o con un bloqueo entre las dos, sigue sin verla, y de las ofertas solo lee la suya.
--   notify_request_closed
--       Cuando quien pidió la cierra, un aviso por persona y solicitud a quienes tienen una oferta en ella. Es del tipo
--       de «Nueva oferta»: la app ya lo pinta y abre la solicitud, y en el teléfono suena donde ya sonaba ese. Al vencer
--       no avisa. Si el aviso falla, la solicitud se cierra igual y queda en el log de Postgres.
--   zona_de_mi_solicitud(solicitud)
--       El punto de una solicitud propia, para volver a pedir lo mismo sin buscar la zona otra vez. De una ajena, nada.
--
-- Las dos políticas preguntan por las ofertas con una función y no con una subconsulta: la de request_responses lee
-- purchase_requests, y una regla que se busca a sí misma da error.
--
-- ORDEN CON LA WEB: da igual. Sin esta migración, quien ofertó ve lo de hoy y el formulario se abre sin la zona.
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261231000100_solicitudes_para_quien_oferto_rollback.sql
-- Prueba: scripts/test-solicitudes-propias-y-ofertadas-sql.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. Cada función no está, o es esta misma. Con otro cuerpo hay una versión posterior y no se pisa.
DO $freno$
DECLARE
  v record;
  v_md5 text;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('vicino_guard.solicitudes_que_oferte()', '2a63538e6be736ef5b5a0788076c1350'),
      ('public.notify_request_closed()', '30db02e8b8cc8b526b99486c6874f6ed'),
      ('public.zona_de_mi_solicitud(uuid)', '1f3c6bf72751e162c1d860c513a28ed1')
    ) AS t (firma, nueva)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.firma));
    IF v_md5 <> v.nueva THEN
      RAISE EXCEPTION 'FRENO: % ya existe con otro cuerpo (md5 %). No se aplica nada.', v.firma, v_md5;
    END IF;
  END LOOP;
END
$freno$;

-- 1. Leer la solicitud en la que ofertaste.

CREATE OR REPLACE FUNCTION vicino_guard.solicitudes_que_oferte()
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $mias$
  SELECT coalesce(array_agg(o.request_id), '{}'::uuid[])
    FROM public.request_responses o
   WHERE o.seller_id = (SELECT auth.uid());
$mias$;

COMMENT ON FUNCTION vicino_guard.solicitudes_que_oferte() IS
  'Ids de las solicitudes en las que quien llama tiene una oferta. Para las políticas de lectura, como InitPlan. SECURITY DEFINER para no pasar por la política de request_responses, que lee purchase_requests.';

REVOKE ALL ON FUNCTION vicino_guard.solicitudes_que_oferte() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION vicino_guard.solicitudes_que_oferte() TO authenticated;

-- Una política no se puede crear «si no existe»: nace cerrada y abajo recibe su regla, la primera vez y las demás.
DO $politicas$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy p
                  WHERE p.polrelid = 'public.purchase_requests'::regclass AND p.polname = 'purchase_requests_select_oferte') THEN
    CREATE POLICY purchase_requests_select_oferte ON public.purchase_requests FOR SELECT TO authenticated USING (false);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy p
                  WHERE p.polrelid = 'public.purchase_request_categories'::regclass AND p.polname = 'prc_select_oferte') THEN
    CREATE POLICY prc_select_oferte ON public.purchase_request_categories FOR SELECT TO authenticated USING (false);
  END IF;
END
$politicas$;

-- La segunda condición es la de purchase_requests_select: el perfil oculto o con un bloqueo contigo no se ve.
ALTER POLICY purchase_requests_select_oferte ON public.purchase_requests
  TO authenticated
  USING (
    id = ANY ((SELECT vicino_guard.solicitudes_que_oferte())::uuid[])
    AND EXISTS (SELECT 1 FROM public.profiles pr
                 WHERE pr.id = purchase_requests.buyer_id AND pr.is_hidden = false)
  );

-- Las categorías, si esa persona puede leer la solicitud.
ALTER POLICY prc_select_oferte ON public.purchase_request_categories
  TO authenticated
  USING (
    request_id = ANY ((SELECT vicino_guard.solicitudes_que_oferte())::uuid[])
    AND EXISTS (SELECT 1 FROM public.purchase_requests pr
                 WHERE pr.id = purchase_request_categories.request_id)
  );

-- 2. Avisar a quienes ofertaron cuando se cierra.

CREATE OR REPLACE FUNCTION public.notify_request_closed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  INSERT INTO public.notifications (user_id, tipo, titulo, mensaje, data)
  SELECT o.seller_id, 'solicitud_oferta', 'Solicitud cerrada',
         'Ya se cerró la solicitud "' || NEW.title || '"',
         jsonb_build_object('request_id', NEW.id)
    FROM public.request_responses o
   WHERE o.request_id = NEW.id
     -- Solo si la cierra quien la pidió, no un proceso interno.
     AND NEW.buyer_id = (SELECT auth.uid())
     AND NOT EXISTS (
       SELECT 1 FROM public.user_blocks b
        WHERE (b.blocker_id = NEW.buyer_id AND b.blocked_id = o.seller_id)
           OR (b.blocker_id = o.seller_id AND b.blocked_id = NEW.buyer_id))
     AND NOT EXISTS (
       SELECT 1 FROM public.notifications n
        WHERE n.user_id = o.seller_id
          AND n.tipo = 'solicitud_oferta'
          AND n.data ->> 'request_id' = NEW.id::text);
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'no se pudo avisar del cierre de la solicitud id=%: % (sqlstate %)', NEW.id, SQLERRM, SQLSTATE;
  RETURN NEW;
END;
$fn$;

COMMENT ON FUNCTION public.notify_request_closed() IS
  'Disparador de purchase_requests: al cerrarla quien la pidió, un aviso a cada persona con una oferta en ella.';

-- Función interna de disparador, nunca RPC.
REVOKE ALL ON FUNCTION public.notify_request_closed() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER on_request_closed_notify
  AFTER UPDATE OF status ON public.purchase_requests
  FOR EACH ROW
  WHEN (OLD.status = 'open'::public.request_status AND NEW.status = 'closed'::public.request_status)
  EXECUTE FUNCTION public.notify_request_closed();

-- 3. Volver a pedir en la misma zona.

CREATE OR REPLACE FUNCTION public.zona_de_mi_solicitud(p_solicitud uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $zona$
  SELECT jsonb_build_object('lat', public.ST_Y(pr.ubicacion_geo::public.geometry),
                            'lng', public.ST_X(pr.ubicacion_geo::public.geometry))
    FROM public.purchase_requests pr
   WHERE pr.id = p_solicitud AND pr.buyer_id = (SELECT auth.uid()) AND pr.ubicacion_geo IS NOT NULL;
$zona$;

COMMENT ON FUNCTION public.zona_de_mi_solicitud(uuid) IS
  'El punto de una solicitud propia, {lat, lng}, para volver a pedir lo mismo. Nulo si es ajena, no existe o no tiene punto.';

REVOKE ALL ON FUNCTION public.zona_de_mi_solicitud(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.zona_de_mi_solicitud(uuid) TO authenticated, service_role;

DO $verifica$
DECLARE
  v record;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('vicino_guard.solicitudes_que_oferte()', 's', '2a63538e6be736ef5b5a0788076c1350', true),
      ('public.notify_request_closed()', 'v', '30db02e8b8cc8b526b99486c6874f6ed', false),
      ('public.zona_de_mi_solicitud(uuid)', 's', '1f3c6bf72751e162c1d860c513a28ed1', true)
    ) AS t (firma, clase, nueva, la_llama_el_cliente)
  LOOP
    -- El dueño tiene que ser el de las tablas: con otro, la función vería solo lo que ve quien la llama.
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = v.firma::regprocedure AND p.prosecdef AND p.provolatile = v.clase::"char"
                      AND p.proconfig = ARRAY['search_path=""'] AND md5(replace(p.prosrc, chr(13), '')) = v.nueva
                      AND p.proowner = ALL (SELECT c.relowner FROM pg_catalog.pg_class c
                                             WHERE c.oid IN ('public.purchase_requests'::regclass, 'public.request_responses'::regclass)))
       OR has_function_privilege('anon', v.firma, 'EXECUTE')
       OR has_function_privilege('authenticated', v.firma, 'EXECUTE') <> v.la_llama_el_cliente THEN
      RAISE EXCEPTION '% no quedó como debe', v.firma;
    END IF;
  END LOOP;

  IF (SELECT count(*) FROM pg_catalog.pg_policies p
       WHERE p.schemaname = 'public' AND p.cmd = 'SELECT' AND p.permissive = 'PERMISSIVE'
         AND ((p.tablename = 'purchase_requests' AND p.policyname = 'purchase_requests_select_oferte' AND p.qual LIKE '%is_hidden%')
              OR (p.tablename = 'purchase_request_categories' AND p.policyname = 'prc_select_oferte'))
         AND p.roles = ARRAY['authenticated'::name] AND p.qual LIKE '%solicitudes_que_oferte%') <> 2
     OR NOT (SELECT bool_and(c.relrowsecurity) FROM pg_catalog.pg_class c
              WHERE c.oid IN ('public.purchase_requests'::regclass, 'public.purchase_request_categories'::regclass)) THEN
    RAISE EXCEPTION 'solicitudes: la lectura no quedó como debe';
  END IF;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
