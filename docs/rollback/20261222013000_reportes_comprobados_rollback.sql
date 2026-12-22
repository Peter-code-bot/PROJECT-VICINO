-- Reversion de 20261222013000_reportes_comprobados.sql
--
-- Devuelve a como estaban las tres funciones y la politica que cambio, y sus
-- comentarios; quita la funcion nueva, su disparador y la regla del comentario, y
-- borra la version del ledger.
--
-- No toca filas: los reportes guardados y lo que se oculto se quedan. A los de
-- seguridad infantil les vuelve a tocar el tope de 10 por hora. Con esto va tambien la
-- ruta /api/reports anterior: la nueva deja a la base mirar que se puede reportar.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola
-- transaccion. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Si otra migracion cambio despues una de estas funciones, revertir aqui se llevaria
-- ese cambio.
DO $preflight$
DECLARE
  v record;
  v_cuerpo text;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('vicino_guard.reporte_con_ritmo()', '5aa5ba4bd39e40e252ae8b7b6a3f7571', '708a654c9f02cb41b9e9117d4cc0754b'),
      ('public.notify_report_created()', 'ef1648fa8ec972314216ab353c036c7c', 'eaaaff163864940a915ca9337337eb9b'),
      ('vicino_guard.hilo_pasa_sus_reportes()', 'af5c09177c0728bbb5e284abed1dd373', 'eba0a28c7a61e9dadf26a9fc63814241'),
      ('vicino_guard.reporte_con_contenido()', NULL, '7176d1f782684eb0b3d92efcfbc61dbf')
    ) AS t (firma, anterior, de_la_migracion)
  LOOP
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo
      FROM pg_proc p
     WHERE p.oid = to_regprocedure(v.firma);
    IF v_cuerpo IS DISTINCT FROM v.anterior AND v_cuerpo IS DISTINCT FROM v.de_la_migracion THEN
      RAISE EXCEPTION '% cambio despues de esta migracion (%): revierte antes la que la cambio',
        v.firma, coalesce(v_cuerpo, 'no existe');
    END IF;
  END LOOP;

  SELECT pg_get_expr(p.polwithcheck, p.polrelid) INTO v_cuerpo
    FROM pg_policy p
   WHERE p.polrelid = 'public.reports'::regclass AND p.polname = 'users_can_create_reports';
  IF v_cuerpo IS NULL
     OR (v_cuerpo NOT LIKE '%puedo_ver_evento(target_id)%'
         AND v_cuerpo <> '(( SELECT auth.uid() AS uid) = reporter_id)') THEN
    RAISE EXCEPTION 'la politica users_can_create_reports cambio despues de esta migracion (%)',
      coalesce(v_cuerpo, 'no existe');
  END IF;
END
$preflight$;

DROP TRIGGER IF EXISTS trg_reports_contenido ON public.reports;
DROP FUNCTION IF EXISTS vicino_guard.reporte_con_contenido();
ALTER TABLE public.reports DROP CONSTRAINT IF EXISTS reports_description_max;

-- Politica y comentario de 20261221203600.
ALTER POLICY "users_can_create_reports" ON public.reports
  WITH CHECK (
    (select auth.uid()) = reporter_id
    AND (
      target_type IN ('listing', 'user', 'review', 'community_post')
      OR (
        target_type = 'message'
        AND EXISTS (
          SELECT 1
            FROM public.messages m
            JOIN public.chats c ON c.id = m.chat_id
           WHERE m.id = reports.target_id
             AND (select auth.uid()) IN (c.comprador_id, c.vendedor_id)
        )
      )
      OR (
        target_type = 'community_event'
        AND vicino_guard.puedo_ver_evento(target_id)
      )
    )
  );

COMMENT ON FUNCTION vicino_guard.puedo_ver_evento(uuid) IS
  'true si detalle_evento le devuelve ese evento a quien tiene la sesion. La usa la politica users_can_create_reports: un evento lo reporta quien lo puede ver.';

-- Cuerpo y comentario de 20261221220500.
CREATE OR REPLACE FUNCTION vicino_guard.reporte_con_ritmo()
 RETURNS trigger
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  c_por_hora CONSTANT integer := 10;
  v_cuantos integer;
BEGIN
  -- A nombre de otra persona lo rechaza la politica de reports, que se evalua
  -- despues: aqui ni se toma su llave ni se dice cuantos lleva.
  IF NEW.reporter_id IS DISTINCT FROM auth.uid() THEN
    RETURN NEW;
  END IF;

  -- Hasta el final de la transaccion: los disparadores que ocultan contenido
  -- corren con la llave tomada.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('reports:ritmo:' || NEW.reporter_id::text, 0));

  SELECT count(*) INTO v_cuantos
    FROM public.reports r
   WHERE r.reporter_id = NEW.reporter_id
     AND r.created_at > pg_catalog.now() - interval '1 hour';

  IF v_cuantos >= c_por_hora THEN
    -- PostgREST convierte PT429 en un 429, y /api/reports muestra este texto.
    RAISE EXCEPTION 'Has enviado demasiados reportes. Espera un momento e intenta de nuevo.'
      USING ERRCODE = 'PT429';
  END IF;

  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION vicino_guard.reporte_con_ritmo() IS
  'Disparador BEFORE INSERT de reports. Una cuenta guarda hasta 10 reportes por hora (PT429) y los suyos se cuentan uno detras de otro.';

-- Cuerpo de 20260826070000.
CREATE OR REPLACE FUNCTION public.notify_report_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_secret text;
BEGIN
  SELECT decrypted_secret
    INTO v_secret
    FROM vault.decrypted_secrets
   WHERE name = 'webhook_secret';

  IF v_secret IS NULL THEN
    RAISE WARNING 'webhook_secret no esta en Vault; no se notifica el reporte id=%', NEW.id;
    RETURN NEW;
  END IF;

  PERFORM net.http_post(
    url     := 'https://vicinomarket.com/api/admin/report-webhook',
    headers := jsonb_build_object(
      'Content-Type',     'application/json',
      'x-webhook-secret', v_secret
    ),
    -- Mismo sobre que emite un Database Webhook de Supabase, porque
    -- apps/web/app/api/admin/report-webhook/route.ts espera exactamente esa forma.
    body    := jsonb_build_object(
      'type',       'INSERT',
      'table',      'reports',
      'schema',     'public',
      'record',     to_jsonb(NEW),
      'old_record', null
    ),
    -- 5000 ms (el default de pg_net) no alcanza para un arranque en frio. Mismo
    -- criterio que 20260826061500_pg_net_timeouts_for_cron_jobs.sql.
    timeout_milliseconds := 30000
  );

  RETURN NEW;

EXCEPTION WHEN OTHERS THEN
  -- Se traga el error a proposito: que la notificacion falle no puede abortar el
  -- INSERT y dejar a una persona sin poder reportar. El precio es que el fallo
  -- solo queda en el log de Postgres y en net._http_response — que es justo la
  -- ceguera de fondo de este proyecto. La solucion real es una alerta sobre las
  -- respuestas no-2xx, no un parche mas en este trigger.
  RAISE WARNING 'fallo al notificar el reporte id=%: % (sqlstate %)',
                NEW.id, SQLERRM, SQLSTATE;
  RETURN NEW;
END;
$function$;

-- Cuerpo y comentario de 20261221203600.
CREATE OR REPLACE FUNCTION vicino_guard.hilo_pasa_sus_reportes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_evento uuid;
BEGIN
  -- Si lo que se borra es la comunidad entera, el evento se va detras: sin
  -- comunidad no se pasa nada y los reportes se cierran como siempre.
  SELECT e.id INTO v_evento
    FROM public.community_events e
    JOIN public.communities c ON c.id = e.community_id
   WHERE e.post_id = OLD.id;
  IF FOUND THEN
    UPDATE public.reports r
       SET target_type = 'community_event'::public.report_target_type,
           target_id   = v_evento
     WHERE r.target_type = 'community_post'::public.report_target_type
       AND r.target_id = OLD.id
       AND r.status IN ('pending'::public.report_status, 'reviewed'::public.report_status)
       AND NOT EXISTS (
         SELECT 1
           FROM public.reports y
          WHERE y.target_type = 'community_event'::public.report_target_type
            AND y.target_id = v_evento
            AND y.reporter_id = r.reporter_id
       );
  END IF;
  RETURN OLD;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'no se pudieron pasar al evento los reportes de la publicacion %: %', OLD.id, SQLERRM;
  RETURN OLD;
END;
$function$;

COMMENT ON FUNCTION vicino_guard.hilo_pasa_sus_reportes() IS
  'BEFORE DELETE en community_posts, solo publicaciones de muro (trigger hilo_pasa_sus_reportes). Si es el hilo de un evento, sus reportes pendientes o en revision pasan a apuntar al evento, salvo que esa persona ya lo hubiera reportado. Un fallo solo avisa: borrar la publicacion no depende de esto.';

DELETE FROM supabase_migrations.schema_migrations
 WHERE version = '20261222013000';

COMMIT;
