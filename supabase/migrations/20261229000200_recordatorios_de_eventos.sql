-- Recordatorios de los eventos de una comunidad: a quien marcó «Asistiré» se le avisa la víspera y dos horas antes.
--
-- Cada recordatorio es un aviso en la campana, y suena en el teléfono de quien no haya apagado «Comunidades».
--
-- Cuándo, con la hora de Puebla:
--   * La víspera, de una hora antes a una después de la hora del evento, y solo de 8:00 a 22:00. El de un evento de
--     madrugada espera a la mañana, y el de uno de noche se adelanta. Es la regla de las citas:
--     supabase/functions/send-appointment-reminders/recordatorios.ts.
--   * Dos horas antes, a la hora que toque, y mientras falte más de media hora.
--   * Nunca los dos a la vez. Si la tarea estuvo parada y a uno se le pasó la hora, ese ya no se manda.
--
-- A quién: a quien marcó «Asistiré» y todavía puede abrir el evento. A quien organiza, solo si también lo marcó. Si el
-- evento se canceló o está oculto, o la comunidad está archivada u oculta, a nadie.
--
-- Una vez por fecha: el evento guarda para qué inicio se recordó ya. Si cambia de fecha, vuelve a tocar enseguida; si
-- la cambian más veces, se repite a lo más una vez por hora, como el aviso de «cambio» de la campana.
--
-- ORDEN: primero la web, después la función send-push y al final esta migración. Con la web de antes, el aviso sale sin
-- su icono y no abre el evento. Con la send-push de antes, el aviso queda en la campana pero el teléfono no suena,
-- porque contesta 400. Aplicarla también enciende el disparador del teléfono, si alguien lo había apagado.
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica. Se puede repetir.
-- Reversión: docs/rollback/20261229000200_recordatorios_de_eventos_rollback.sql.
-- Prueba: scripts/test-recordatorios-de-eventos-sql.ts.

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.community_events
  ADD COLUMN IF NOT EXISTS recordatorio_1d_de timestamptz,
  ADD COLUMN IF NOT EXISTS recordatorio_2h_de timestamptz,
  ADD COLUMN IF NOT EXISTS recordatorio_repetido_at timestamptz;

COMMENT ON COLUMN public.community_events.recordatorio_1d_de IS
  'Para qué inicio se mandó ya el recordatorio de la víspera. Si no es igual a inicia_at, falta. La escribe recordar_eventos_de_comunidad().';
COMMENT ON COLUMN public.community_events.recordatorio_2h_de IS
  'Para qué inicio se mandó ya el recordatorio de dos horas antes. Si no es igual a inicia_at, falta. La escribe recordar_eventos_de_comunidad().';
COMMENT ON COLUMN public.community_events.recordatorio_repetido_at IS
  'Cuándo se repitió por última vez un recordatorio porque el evento cambió de fecha. Se repite a lo más una vez por hora. La escribe recordar_eventos_de_comunidad().';

CREATE OR REPLACE FUNCTION public.recordar_eventos_de_comunidad()
RETURNS integer
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $recordar$
DECLARE
  v_ahora  CONSTANT timestamptz := now();
  -- El reloj de Puebla: seis horas atrás de UTC todo el año.
  v_reloj  CONSTANT timestamp := v_ahora AT TIME ZONE INTERVAL '-06:00';
  v_evento record;
  v_n      integer := 0;
BEGIN
  FOR v_evento IN
    SELECT e.id, e.community_id, toca.cual, ya.de IS NOT NULL AS repite, van.personas,
           'Recordatorio: ' || e.titulo AS titulo,
           -- Con el día y la hora: puede leerse tarde, y «mañana» solo sería otro día.
           CASE toca.cual WHEN '1d' THEN 'Mañana, ' || es.dia || ', '
                          ELSE upper(left(es.dia, 1)) || substr(es.dia, 2) || ' ' END
             || es.hora || ' en ' || e.lugar_nombre AS mensaje
      FROM public.community_events e
      JOIN public.communities c ON c.id = e.community_id
     CROSS JOIN LATERAL (SELECT e.inicia_at AT TIME ZONE INTERVAL '-06:00' AS inicia) puebla
     CROSS JOIN LATERAL (
       -- A qué hora toca la víspera: a la del evento, sin salirse de 9:00 a 21:00.
       SELECT least(greatest(puebla.inicia::time, time '09:00'), time '21:00') AS hora) vispera
     CROSS JOIN LATERAL (
       SELECT CASE
         WHEN e.inicia_at > v_ahora + interval '30 minutes' AND e.inicia_at <= v_ahora + interval '2 hours' THEN '2h'
         WHEN puebla.inicia::date = v_reloj::date + 1 AND v_reloj::time < time '22:00'
              AND v_reloj::time > vispera.hora - interval '1 hour'
              AND v_reloj::time <= vispera.hora + interval '1 hour' THEN '1d'
       END AS cual) toca
     CROSS JOIN LATERAL (
       -- Para qué inicio salió ya este recordatorio. Si fue para otro, el de ahora lo repite.
       SELECT CASE toca.cual WHEN '1d' THEN e.recordatorio_1d_de ELSE e.recordatorio_2h_de END AS de) ya
     CROSS JOIN LATERAL (
       SELECT (ARRAY['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'])
                [extract(dow FROM puebla.inicia)::int + 1] || ' ' || extract(day FROM puebla.inicia) AS dia,
              CASE WHEN extract(hour FROM puebla.inicia) IN (1, 13) THEN 'a la ' ELSE 'a las ' END
                || to_char(puebla.inicia, 'FMHH12:MI a.m.') AS hora) es
     CROSS JOIN LATERAL (
       -- Quien marcó «Asistiré» y todavía puede abrir el evento. Es la regla de comunidad_ve_eventos(), que aquí no
       -- sirve porque pregunta por la persona de la sesión, y esta tarea no tiene.
       SELECT ARRAY(
         SELECT a.user_id
           FROM public.community_event_rsvps a
           JOIN public.profiles p ON p.id = a.user_id
          WHERE a.event_id = e.id AND NOT p.is_hidden
            AND (EXISTS (SELECT 1 FROM public.community_members m
                          WHERE m.community_id = c.id AND m.user_id = a.user_id AND m.left_at IS NULL)
              OR (NOT c.es_privada
                  AND NOT EXISTS (SELECT 1 FROM public.user_blocks b
                                   WHERE (b.blocker_id = c.owner_id AND b.blocked_id = a.user_id)
                                      OR (b.blocker_id = a.user_id AND b.blocked_id = c.owner_id))))
       ) AS personas) van
     WHERE e.cancelado_at IS NULL AND NOT e.oculto_por_moderacion
       AND NOT c.is_hidden AND c.archived_at IS NULL
       AND toca.cual IS NOT NULL
       AND ya.de IS DISTINCT FROM e.inicia_at
       -- Mover la fecha una y otra vez no hace sonar el teléfono en cada vuelta. Solo cuentan las repeticiones, para
       -- que un único cambio no espere. Son 55 minutos porque pg_cron no arranca en el segundo exacto.
       AND (ya.de IS NULL OR e.recordatorio_repetido_at IS NULL
         OR e.recordatorio_repetido_at <= v_ahora - interval '55 minutes')
       AND cardinality(van.personas) > 0
     ORDER BY e.inicia_at
     LIMIT 200
       -- Apuntarse, cambiar la fecha y cancelar toman esta misma fila. La que otra transacción tenga tomada se salta sin
       -- esperar, y va en la vuelta siguiente.
       FOR UPDATE OF e SKIP LOCKED
  LOOP
    -- Los avisos y la marca de un evento van juntos: si algo falla se deshacen, se reintenta en la vuelta siguiente y
    -- los demás eventos siguen.
    BEGIN
      -- comunidad_notifica_varios no lanza sus errores: contesta cuántos avisos escribió. Con cero no se marca.
      IF public.comunidad_notifica_varios(
           v_evento.personas, 'comunidad_evento_recordatorio', v_evento.titulo, v_evento.mensaje,
           jsonb_build_object('community_id', v_evento.community_id, 'event_id', v_evento.id,
                              'accion', 'recordatorio_' || v_evento.cual)) > 0 THEN
        UPDATE public.community_events
           SET recordatorio_1d_de = CASE v_evento.cual WHEN '1d' THEN inicia_at ELSE recordatorio_1d_de END,
               recordatorio_2h_de = CASE v_evento.cual WHEN '2h' THEN inicia_at ELSE recordatorio_2h_de END,
               recordatorio_repetido_at = CASE WHEN v_evento.repite THEN v_ahora ELSE recordatorio_repetido_at END
         WHERE id = v_evento.id;
        v_n := v_n + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'recordar_eventos_de_comunidad: el evento % queda para la vuelta siguiente (%)', v_evento.id, SQLSTATE;
    END;
  END LOOP;
  RETURN v_n;
END
$recordar$;

COMMENT ON FUNCTION public.recordar_eventos_de_comunidad() IS
  'Recuerda los eventos de comunidades a quien marcó «Asistiré»: la víspera y dos horas antes, una vez por fecha. Cuántos eventos recordó. La corre pg_cron cada 15 minutos.';

-- Interna: la corre pg_cron, con los permisos de quien la programa. Desde la app no se puede llamar.
REVOKE ALL ON FUNCTION public.recordar_eventos_de_comunidad() FROM PUBLIC, anon, authenticated, service_role;

DO $freno$
DECLARE
  v_otros text;
BEGIN
  -- Lo de abajo cambia la lista de avisos de la campana que suenan en el teléfono. Si la que hay trae uno que aquí no
  -- está, cambiarla lo callaría: antes hay que agregarlo.
  SELECT string_agg(suena.tipo[1], ', ') INTO v_otros
    FROM pg_catalog.pg_trigger t
   CROSS JOIN LATERAL regexp_matches(pg_catalog.pg_get_triggerdef(t.oid), '''([^'']+)''', 'g') AS suena(tipo)
   WHERE t.tgrelid = 'public.notifications'::regclass AND t.tgname = 'push_on_notification_pgnet'
     AND suena.tipo[1] NOT IN ('recordatorio_cita_1d', 'recordatorio_cita_1h', 'solicitud_oferta',
                               'comunidad_evento_recordatorio');
  IF v_otros IS NOT NULL THEN
    RAISE EXCEPTION 'recordatorios de eventos: el teléfono ya suena con % y esta migración lo callaría', v_otros;
  END IF;
END
$freno$;

-- Los de antes (20261222224103) y el recordatorio de un evento. Los demás avisos de un evento (nuevo, cambio y
-- cancelado) son comunidad_evento y se quedan en la campana.
CREATE OR REPLACE TRIGGER push_on_notification_pgnet
  AFTER INSERT ON public.notifications
  FOR EACH ROW
  WHEN (NEW.tipo IN ('recordatorio_cita_1d', 'recordatorio_cita_1h', 'solicitud_oferta', 'comunidad_evento_recordatorio'))
  EXECUTE FUNCTION public.call_send_push_on_notification();

SELECT cron.schedule('recordatorios-de-eventos', '*/15 * * * *', 'SELECT public.recordar_eventos_de_comunidad()');

DO $verifica$
DECLARE
  c_f CONSTANT regprocedure := 'public.recordar_eventos_de_comunidad()'::regprocedure;
BEGIN
  IF has_function_privilege('anon', c_f, 'EXECUTE') OR has_function_privilege('authenticated', c_f, 'EXECUTE')
     OR has_function_privilege('service_role', c_f, 'EXECUTE')
     OR has_column_privilege('authenticated', 'public.community_events', 'recordatorio_1d_de', 'SELECT, UPDATE')
     OR has_column_privilege('authenticated', 'public.community_events', 'recordatorio_2h_de', 'SELECT, UPDATE')
     OR has_column_privilege('authenticated', 'public.community_events', 'recordatorio_repetido_at', 'SELECT, UPDATE') THEN
    RAISE EXCEPTION 'recordar_eventos_de_comunidad: permisos inesperados';
  END IF;
  IF (SELECT position('s' || chr(225) || 'bado' IN prosrc) FROM pg_catalog.pg_proc WHERE oid = c_f) = 0 THEN
    RAISE EXCEPTION 'recordar_eventos_de_comunidad: los acentos llegaron estropeados';
  END IF;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
