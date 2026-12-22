-- Reportes: que se puede reportar lo decide la base, los de seguridad infantil se
-- guardan siempre, y al irse el hilo de un evento se vuelven a contar los suyos.
--
-- Que queda:
--   1. Lo que reporta una sesion existe (404), no es suyo (403) y su comentario cabe
--      en 500 caracteres. No importa si quien reporta lo ve en ese momento: puede
--      haber un bloqueo, estar oculto o ser de una comunidad de la que salio. Un
--      mensaje, solo quien esta en esa conversacion. Lo revisa un disparador; la
--      politica users_can_create_reports queda solo para a nombre de quien va.
--   2. Los de seguridad infantil no entran en el tope de 10 por hora de
--      20261221220500 ni gastan ese cupo: se guardan siempre y siempre llegan a la
--      cola critica. El tope es de lo que provocan, por cuenta: 3 contenidos
--      ocultados al dia (20260912220000) y, desde aqui, 10 correos por hora.
--   3. Al borrar el hilo de un evento, sus reportes pasan al evento, menos el de quien
--      ya tenga uno alli, y se cuentan otra vez: con 3 abiertos se oculta, como si
--      hubieran llegado ahi. Si falla pasar uno de seguridad infantil, el hilo no se
--      borra.
--
-- Que NO cambia: cuando se oculta algo al reportarlo, el tope de los demas motivos,
-- los permisos ni ninguna fila. Los puntos 1 y 2 miran la sesion de quien reporta:
-- lo que escriba el servidor sin sesion no pasa por ellos, salvo el largo del
-- comentario y los correos.
--
-- Orden con la app: primero esto. La ruta /api/reports ya no busca el contenido:
-- traduce lo que la base contesta.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica.
-- Reversion: docs/rollback/20261222160000_reportes_comprobados_rollback.sql
-- Prueba: scripts/test-reportes-comprobados-sql.ts
-- Se puede repetir mientras no se haya aplicado 20261222170000, que parte de esta.

SET LOCAL lock_timeout = '5s';

-- Las tres funciones y la politica que cambian son las conocidas. md5 del cuerpo sin
-- retornos de carro: el vigente el 22-dic-2026 y el de este archivo.
DO $preflight$
DECLARE
  v record;
  v_cuerpo text;
BEGIN
  IF to_regprocedure('vicino_guard.reporte_con_ritmo()') IS NULL THEN
    RAISE EXCEPTION 'falta aplicar 20261221220500_reportes_ritmo_y_aviso_anotado';
  END IF;

  FOR v IN
    SELECT * FROM (VALUES
      ('vicino_guard.reporte_con_ritmo()', '5aa5ba4bd39e40e252ae8b7b6a3f7571', '708a654c9f02cb41b9e9117d4cc0754b'),
      ('public.notify_report_created()', 'ef1648fa8ec972314216ab353c036c7c', 'eaaaff163864940a915ca9337337eb9b'),
      ('vicino_guard.hilo_pasa_sus_reportes()', 'af5c09177c0728bbb5e284abed1dd373', 'eba0a28c7a61e9dadf26a9fc63814241')
    ) AS t (firma, vigente, nueva)
  LOOP
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo
      FROM pg_proc p
     WHERE p.oid = to_regprocedure(v.firma);
    IF v_cuerpo IS DISTINCT FROM v.vigente AND v_cuerpo IS DISTINCT FROM v.nueva THEN
      RAISE EXCEPTION '% no es la conocida (%): parte de su cuerpo vivo y rehaz esta migracion',
        v.firma, coalesce(v_cuerpo, 'no existe');
    END IF;
  END LOOP;

  SELECT pg_get_expr(p.polwithcheck, p.polrelid) INTO v_cuerpo
    FROM pg_policy p
   WHERE p.polrelid = 'public.reports'::regclass AND p.polname = 'users_can_create_reports';
  IF v_cuerpo IS NULL
     OR (v_cuerpo NOT LIKE '%puedo_ver_evento(target_id)%'
         AND v_cuerpo <> '(( SELECT auth.uid() AS uid) = reporter_id)') THEN
    RAISE EXCEPTION 'la politica users_can_create_reports no es la conocida (%)',
      coalesce(v_cuerpo, 'no existe');
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- 1. Que se puede reportar: lo que existe y es de otra persona
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION vicino_guard.reporte_con_contenido()
 RETURNS trigger
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_autor uuid;
BEGIN
  -- A nombre de otra persona lo rechaza la politica de reports, que se evalua
  -- despues.
  IF auth.uid() IS NULL OR NEW.reporter_id IS DISTINCT FROM auth.uid() THEN
    RETURN NEW;
  END IF;

  -- No se mira si quien reporta lo ve ahora. Con KEY SHARE, quien lo quiera borrar
  -- espera a que el reporte quede guardado y ya lo encuentra. Una resena es de quien
  -- la escribio: quien la recibio la puede reportar.
  CASE NEW.target_type::text
    WHEN 'listing' THEN
      SELECT x.creador_id INTO v_autor
        FROM public.products_services x WHERE x.id = NEW.target_id FOR KEY SHARE;
    WHEN 'user' THEN
      SELECT x.id INTO v_autor
        FROM public.profiles x WHERE x.id = NEW.target_id FOR KEY SHARE;
    WHEN 'review' THEN
      SELECT x.reviewer_id INTO v_autor
        FROM public.reviews x WHERE x.id = NEW.target_id FOR KEY SHARE;
    WHEN 'message' THEN
      SELECT x.autor_id INTO v_autor
        FROM public.messages x
        JOIN public.chats c ON c.id = x.chat_id
       WHERE x.id = NEW.target_id
         AND NEW.reporter_id IN (c.comprador_id, c.vendedor_id)
         FOR KEY SHARE OF x;
    WHEN 'community_post' THEN
      SELECT x.author_id INTO v_autor
        FROM public.community_posts x WHERE x.id = NEW.target_id FOR KEY SHARE;
    WHEN 'community_event' THEN
      -- Su fila no se toma: quien lo edita la pide despues de la llave de mando, y
      -- ocultarlo pide esa llave mas adelante. Tampoco se borra suelto: se va con su
      -- comunidad.
      SELECT x.creado_por INTO v_autor
        FROM public.community_events x WHERE x.id = NEW.target_id;
    ELSE
      RAISE EXCEPTION 'target_type sin regla: %', NEW.target_type USING ERRCODE = '22023';
  END CASE;

  -- PostgREST convierte PT404 y PT403 en ese status, y /api/reports muestra
  -- estos textos.
  IF NOT FOUND THEN
    RAISE EXCEPTION 'El contenido reportado no existe o fue eliminado.' USING ERRCODE = 'PT404';
  END IF;
  IF v_autor = NEW.reporter_id THEN
    RAISE EXCEPTION 'No puedes reportar tu propio contenido.' USING ERRCODE = 'PT403';
  END IF;

  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION vicino_guard.reporte_con_contenido() IS
  'Disparador BEFORE INSERT de reports, para lo que reporta una sesion: el contenido existe (PT404; un mensaje, en una conversacion de quien reporta) y no es suyo (PT403). No mira si lo ve ahora. Un tipo reportable nuevo se anade aqui.';

REVOKE ALL ON FUNCTION vicino_guard.reporte_con_contenido() FROM PUBLIC, anon, authenticated, service_role;

-- Por su nombre corre antes que trg_reports_ritmo: lo que no vale no toma la llave.
CREATE OR REPLACE TRIGGER trg_reports_contenido
  BEFORE INSERT ON public.reports
  FOR EACH ROW EXECUTE FUNCTION vicino_guard.reporte_con_contenido();

-- La politica se evalua despues, con lo que la sesion alcanza a leer. Le queda lo suyo:
-- a nombre de quien va el reporte.
ALTER POLICY "users_can_create_reports" ON public.reports
  WITH CHECK ((select auth.uid()) = reporter_id);

COMMENT ON FUNCTION vicino_guard.puedo_ver_evento(uuid) IS
  'Sin uso desde 20261222160000: la llamaba la politica users_can_create_reports.';

DO $limite$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.reports'::regclass AND conname = 'reports_description_max'
  ) THEN
    ALTER TABLE public.reports
      ADD CONSTRAINT reports_description_max CHECK (char_length(description) <= 500);
  END IF;
END
$limite$;

-- ---------------------------------------------------------------------------
-- 2. Los de seguridad infantil se guardan siempre
-- ---------------------------------------------------------------------------
-- Cuerpo de 20261221220500, igual, sin contar los de seguridad infantil.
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

  -- Hasta el final de la transaccion: los disparadores que ocultan contenido y
  -- mandan el correo corren con la llave tomada.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('reports:ritmo:' || NEW.reporter_id::text, 0));

  -- Uno de seguridad infantil no se pierde por este tope, ni lo gasta.
  IF NEW.reason = 'child_safety'::public.report_reason THEN
    RETURN NEW;
  END IF;

  SELECT count(*) INTO v_cuantos
    FROM public.reports r
   WHERE r.reporter_id = NEW.reporter_id
     AND r.reason <> 'child_safety'::public.report_reason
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
  'Disparador BEFORE INSERT de reports. Una cuenta guarda hasta 10 reportes por hora (PT429); los de child_safety no tienen tope ni cuentan. Los de una misma cuenta se guardan uno detras de otro.';

-- Cuerpo de 20260826070000, igual, con el tope de correos al principio.
CREATE OR REPLACE FUNCTION public.notify_report_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_secret text;
BEGIN
  -- Los demas motivos ya traen el tope de reporte_con_ritmo. Los de seguridad
  -- infantil se guardan siempre: despues de 10 correos en una hora por la misma
  -- cuenta, el resto entra en la cola critica sin mandar otro. Los que llegan en
  -- un mismo envio se cuentan por orden de id.
  IF NEW.reason = 'child_safety'::public.report_reason AND (
    SELECT count(*)
      FROM public.reports r
     WHERE r.reporter_id = NEW.reporter_id
       AND r.reason = 'child_safety'::public.report_reason
       AND r.created_at > pg_catalog.now() - interval '1 hour'
       AND (r.created_at <> NEW.created_at OR r.id < NEW.id)
  ) >= 10 THEN
    RETURN NEW;
  END IF;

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

-- ---------------------------------------------------------------------------
-- 3. Al irse el hilo de un evento, sus reportes pasan al evento y se cuentan otra vez
-- ---------------------------------------------------------------------------
-- Parte del cuerpo de 20261221203600. Los de seguridad infantil van fuera de todo
-- EXCEPTION: si no se pueden pasar, el hilo no se borra y se vuelve a intentar.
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
  IF NOT FOUND THEN
    RETURN OLD;
  END IF;

  UPDATE public.reports r
     SET target_type = 'community_event'::public.report_target_type,
         target_id   = v_evento
   WHERE r.target_type = 'community_post'::public.report_target_type
     AND r.target_id = OLD.id
     AND r.reason = 'child_safety'::public.report_reason
     AND r.status IN ('pending'::public.report_status, 'reviewed'::public.report_status)
     AND NOT EXISTS (
       SELECT 1
         FROM public.reports y
        WHERE y.target_type = 'community_event'::public.report_target_type
          AND y.target_id = v_evento
          AND y.reporter_id = r.reporter_id
     );

  BEGIN
    UPDATE public.reports r
       SET target_type = 'community_event'::public.report_target_type,
           target_id   = v_evento
     WHERE r.target_type = 'community_post'::public.report_target_type
       AND r.target_id = OLD.id
       AND r.reason <> 'child_safety'::public.report_reason
       AND r.status IN ('pending'::public.report_status, 'reviewed'::public.report_status)
       AND NOT EXISTS (
         SELECT 1
           FROM public.reports y
          WHERE y.target_type = 'community_event'::public.report_target_type
            AND y.target_id = v_evento
            AND y.reporter_id = r.reporter_id
       );
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'no se pudieron pasar al evento los reportes de la publicacion %: %', OLD.id, SQLERRM;
  END;

  -- El ocultado automatico cuenta al llegar un reporte, y estos no llegaron: cambiaron
  -- de sitio. La marca no se pone con moderar_evento, que tocaria la publicacion que
  -- se esta borrando; el orden de candados es el mismo, publicacion y evento.
  BEGIN
    UPDATE public.community_events e
       SET oculto_por_moderacion = true
     WHERE e.id = v_evento
       AND NOT e.oculto_por_moderacion
       AND (SELECT count(DISTINCT r.reporter_id)
              FROM public.reports r
             WHERE r.target_type = 'community_event'::public.report_target_type
               AND r.target_id = v_evento
               AND r.status IN ('pending'::public.report_status, 'reviewed'::public.report_status)) >= 3;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'no se pudieron contar los reportes del evento %: %', v_evento, SQLERRM;
  END;
  RETURN OLD;
END;
$function$;

COMMENT ON FUNCTION vicino_guard.hilo_pasa_sus_reportes() IS
  'Antes de borrar una publicacion de muro (trigger hilo_pasa_sus_reportes). Si es el hilo de un evento, sus reportes pendientes o en revision pasan a apuntar al evento, salvo que esa persona ya lo hubiera reportado; si asi junta 3 abiertos de personas con cuenta, el evento se oculta. Un fallo solo avisa, salvo al pasar los de child_safety: entonces la publicacion no se borra.';

-- ---------------------------------------------------------------------------
-- Comprobacion: si algo no cuadra, se deshace todo
-- ---------------------------------------------------------------------------
DO $verify$
DECLARE
  v record;
  v_rol text;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.reports'::regclass, 'trg_reports_contenido',
       'vicino_guard.reporte_con_contenido()'::regprocedure),
      ('public.reports'::regclass, 'trg_reports_ritmo',
       'vicino_guard.reporte_con_ritmo()'::regprocedure),
      ('public.reports'::regclass, 'report-notifier',
       'public.notify_report_created()'::regprocedure),
      ('public.community_posts'::regclass, 'hilo_pasa_sus_reportes',
       'vicino_guard.hilo_pasa_sus_reportes()'::regprocedure)
    ) AS t (tabla, disparador, funcion)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_trigger tg
       WHERE tg.tgrelid = v.tabla AND tg.tgname = v.disparador
         AND tg.tgfoid = v.funcion AND tg.tgenabled = 'O'
    ) THEN
      RAISE EXCEPTION 'falta el disparador % en %', v.disparador, v.tabla;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_proc p
       WHERE p.oid = v.funcion AND p.prosecdef AND p.provolatile = 'v'
    ) THEN
      RAISE EXCEPTION '% tiene que ser SECURITY DEFINER y VOLATILE', v.funcion;
    END IF;
  END LOOP;

  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_function_privilege(v_rol, 'vicino_guard.reporte_con_contenido()', 'EXECUTE')
       OR has_function_privilege(v_rol, 'vicino_guard.reporte_con_ritmo()', 'EXECUTE')
       OR has_function_privilege(v_rol, 'vicino_guard.hilo_pasa_sus_reportes()', 'EXECUTE') THEN
      RAISE EXCEPTION '% puede ejecutar una funcion de los disparadores', v_rol;
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policy p
     WHERE p.polrelid = 'public.reports'::regclass
       AND p.polname = 'users_can_create_reports'
       AND p.polcmd = 'a' AND p.polpermissive
       AND pg_get_expr(p.polwithcheck, p.polrelid) = '(( SELECT auth.uid() AS uid) = reporter_id)'
  ) THEN
    RAISE EXCEPTION 'la politica users_can_create_reports no quedo como se espera';
  END IF;
END
$verify$;
