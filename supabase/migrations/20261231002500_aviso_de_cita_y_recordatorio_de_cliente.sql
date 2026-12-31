-- El aviso de una cita nueva en el chat, con su frase nueva, y el recordatorio de un cliente en el telefono.
--
-- 1. El mensaje que deja una cita pasa de «Agende una cita para "X" el 24/12 a las 16:00.» a «Agendé una cita para "X" el 24/12 a
--    las 4:00 PM.». activacion_revisar_dia() lo busca por su texto para certificar el dia: ahora reconoce los dos.
-- 2. recordatorio_cliente, el que quien vende se pone para escribirle a alguien, suena tambien en el telefono. Los que ya sonaban
--    siguen igual. Se calla con «Ventas y citas» y abre el chat de esa persona.
--
-- ORDEN: primero send-push, luego esta migracion y al final la web.
--   send-push nueva funciona con la base y la web de antes. Esta migracion sin ella: el recordatorio se queda en la campana, como
--   hasta ahora, y en la bitacora de send-push queda un 400 por cada uno. La web nueva sin ella: una cita sonaria dos veces.
--   Esta migracion sirve igual con la web de antes que con la de despues.
--
-- FRENO. activacion_revisar_dia() tiene que ser la de 20261222150000, o ser ya esta, y el telefono no puede sonar con algo que esta
-- lista no traiga.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231002500_aviso_de_cita_y_recordatorio_de_cliente_rollback.sql.
-- Prueba: scripts/test-activacion-certificacion-sql.mjs y scripts/test-avisos-al-telefono-sql.ts.

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_md5   text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                    WHERE p.oid = to_regprocedure('actividad_panel_privada.activacion_revisar_dia(date)'));
  v_otros text;
BEGIN
  IF v_md5 IS DISTINCT FROM '3a9a4fc3c186b6bb6aff253e60cdc89e' AND v_md5 IS DISTINCT FROM '6e5e6f40d40dcd3ad6d5d453c2736057' THEN
    RAISE EXCEPTION 'activacion_revisar_dia: el cuerpo vivo no es el revisado (md5 %). No se aplica nada.', coalesce(v_md5, 'no esta');
  END IF;
  -- La lista de avisos que suenan se escribe entera: si la viva trae uno que aqui no esta, cambiarla lo callaria.
  SELECT string_agg(suena.tipo[1], ', ') INTO v_otros
    FROM pg_catalog.pg_trigger t
   CROSS JOIN LATERAL regexp_matches(pg_catalog.pg_get_triggerdef(t.oid), '''([^'']+)''', 'g') AS suena(tipo)
   WHERE t.tgrelid = 'public.notifications'::regclass AND t.tgname = 'push_on_notification_pgnet'
     AND suena.tipo[1] NOT IN ('recordatorio_cita_1d', 'recordatorio_cita_1h', 'solicitud_oferta', 'comunidad_evento_recordatorio',
                     'recordatorio_cliente');
  IF v_otros IS NOT NULL THEN
    RAISE EXCEPTION 'avisos al telefono: ya suena con % y esto lo callaria. No se aplica nada.', v_otros;
  END IF;
END
$freno$;

CREATE OR REPLACE FUNCTION actividad_panel_privada.activacion_revisar_dia(p_dia date) RETURNS text[]
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT array_remove(ARRAY[
    CASE WHEN NOT coalesce(p_dia >= actividad_panel_privada.activacion_dia_inicial(), false)
      OR p_dia >= (statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date
    THEN 'captura_incompleta' END,
    CASE WHEN NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_trigger t
      WHERE t.tgrelid = 'public.products_services'::regclass
        AND t.tgname = 'activacion_registrar_publicacion'
        AND t.tgfoid = to_regprocedure('actividad_panel_privada.activacion_registrar_publicacion()')
        AND t.tgenabled IN ('O', 'A')
    ) THEN 'registro_apagado' END,
    CASE WHEN EXISTS (
      SELECT 1 FROM auth.users u
      WHERE u.created_at >= limites.desde AND u.created_at < limites.hasta AND u.is_anonymous IS FALSE
        AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = u.id)
    ) THEN 'altas_sin_perfil' END,
    -- La app siempre publica en disponible. Que después se pause, se oculte o se elimine
    -- no quita que debió anotarse: sin registro, la captura falló en ese momento.
    CASE WHEN EXISTS (
      SELECT 1 FROM public.products_services s
      JOIN auth.users u ON u.id = s.creador_id
      JOIN public.profiles p ON p.id = u.id
      WHERE s.created_at >= limites.desde AND s.created_at < limites.hasta
        AND p.is_hidden IS FALSE AND u.is_anonymous IS FALSE
        -- activacion_purgar() borra los registros de más de 21 días.
        AND u.created_at >= statement_timestamp() - interval '21 days'
        AND s.created_at >= u.created_at AND s.created_at < u.created_at + interval '168 hours'
        AND NOT EXISTS (SELECT 1 FROM public.cuentas_internas i WHERE i.user_id = u.id)
        AND NOT EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_exclusiones x WHERE x.usuario_id = u.id)
        AND NOT EXISTS (SELECT 1 FROM actividad_panel_privada.activacion_primera_publicacion a WHERE a.usuario_id = u.id)
    ) THEN 'publicaciones_sin_registro' END,
    -- El aviso que escribe avisarCitaEnChat al guardar una cita; la prueba compara el texto
    -- con el código. Vale también el de antes: «Agende» y la hora de 24.
    -- Se mira cita por cita: falta la marca si su aviso está y ninguno la trae.
    -- Así, quien teclee o copie ese texto no deja el día sin certificar.
    CASE WHEN EXISTS (
      SELECT 1 FROM public.appointments c
      JOIN public.messages m ON m.autor_id = c.buyer_id AND m.message_type = 'user_text'
        AND m.created_at >= c.created_at AND m.created_at < c.created_at + interval '10 minutes'
        AND left(m.texto, 6) IN ('Agende', 'Agendé')
        AND substr(m.texto, 7) LIKE ANY (ARRAY[
          ' una cita para "%" el ' || to_char(c.appointment_date, 'DD/MM') || ' a las ' || to_char(c.appointment_start, 'FMHH12:MI AM') || '.',
          ' una cita para "%" el ' || to_char(c.appointment_date, 'DD/MM') || ' a las ' || to_char(c.appointment_start, 'HH24:MI') || '.'])
      WHERE c.created_at > limites.desde - interval '10 minutes' AND c.created_at < limites.hasta
      GROUP BY c.id
      HAVING NOT bool_or(m.es_aviso_automatico)
        AND bool_or(m.is_hidden IS FALSE AND m.created_at >= limites.desde AND m.created_at < limites.hasta)
    ) THEN 'avisos_sin_marca' END
  ], NULL)
  FROM (SELECT p_dia::timestamp AT TIME ZONE 'America/Mexico_City' AS desde,
    (p_dia + 1)::timestamp AT TIME ZONE 'America/Mexico_City' AS hasta) limites;
$$;

CREATE OR REPLACE TRIGGER push_on_notification_pgnet
  AFTER INSERT ON public.notifications
  FOR EACH ROW
  WHEN (NEW.tipo IN ('recordatorio_cita_1d', 'recordatorio_cita_1h', 'solicitud_oferta', 'comunidad_evento_recordatorio',
                     'recordatorio_cliente'))
  EXECUTE FUNCTION public.call_send_push_on_notification();

-- Reemplazar conserva los permisos: nadie de fuera la corre.
DO $verify$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('actividad_panel_privada.activacion_revisar_dia(date)') AND NOT p.prosecdef
                    AND md5(replace(p.prosrc, chr(13), '')) = '6e5e6f40d40dcd3ad6d5d453c2736057' AND p.proconfig @> ARRAY['search_path=""'])
     OR has_function_privilege('anon', 'actividad_panel_privada.activacion_revisar_dia(date)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'actividad_panel_privada.activacion_revisar_dia(date)', 'EXECUTE') THEN
    RAISE EXCEPTION 'activacion_revisar_dia: no quedo como se esperaba';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                  WHERE t.tgrelid = 'public.notifications'::regclass AND t.tgname = 'push_on_notification_pgnet'
                    AND t.tgfoid = to_regprocedure('public.call_send_push_on_notification()') AND t.tgenabled IN ('O', 'A')
                    AND pg_catalog.pg_get_triggerdef(t.oid) LIKE '%''recordatorio_cliente''%') THEN
    RAISE EXCEPTION 'push_on_notification_pgnet: no quedo como se esperaba';
  END IF;
END
$verify$;
