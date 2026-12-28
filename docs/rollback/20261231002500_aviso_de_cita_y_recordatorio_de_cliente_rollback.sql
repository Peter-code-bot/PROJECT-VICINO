-- Reversión de 20261231002500_aviso_de_cita_y_recordatorio_de_cliente.sql.
--
-- El recordatorio de un cliente vuelve a sonar solo en la campana, y la certificación del día vuelve a buscar nada más el texto de
-- antes. Con la web nueva publicada no se rompe nada: si a un aviso de cita le faltara su marca, ese día no se notaría.
-- send-push se puede quedar como está.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transacción. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $antes$
DECLARE
  v_md5   text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                    WHERE p.oid = to_regprocedure('actividad_panel_privada.activacion_revisar_dia(date)'));
  v_otros text;
BEGIN
  IF v_md5 IS DISTINCT FROM '6e5e6f40d40dcd3ad6d5d453c2736057' AND v_md5 IS DISTINCT FROM '3a9a4fc3c186b6bb6aff253e60cdc89e' THEN
    RAISE EXCEPTION 'activacion_revisar_dia: el cuerpo vivo no es el revisado (md5 %). No se revierte nada.', coalesce(v_md5, 'no esta');
  END IF;
  -- La lista de avisos que suenan se escribe entera: si la viva trae uno que aqui no esta, cambiarla lo callaria.
  SELECT string_agg(suena.tipo[1], ', ') INTO v_otros
    FROM pg_catalog.pg_trigger t
   CROSS JOIN LATERAL regexp_matches(pg_catalog.pg_get_triggerdef(t.oid), '''([^'']+)''', 'g') AS suena(tipo)
   WHERE t.tgrelid = 'public.notifications'::regclass AND t.tgname = 'push_on_notification_pgnet'
     AND suena.tipo[1] NOT IN ('recordatorio_cita_1d', 'recordatorio_cita_1h', 'solicitud_oferta', 'comunidad_evento_recordatorio',
                     'recordatorio_cliente');
  IF v_otros IS NOT NULL THEN
    RAISE EXCEPTION 'avisos al telefono: ya suena con % y esto lo callaria. No se revierte nada.', v_otros;
  END IF;
END
$antes$;

-- El cuerpo de 20261222150000, tal cual.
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
    -- con el código. Se mira cita por cita: falta la marca si su aviso está y ninguno la trae.
    -- Así, quien teclee o copie ese texto no deja el día sin certificar.
    CASE WHEN EXISTS (
      SELECT 1 FROM public.appointments c
      JOIN public.messages m ON m.autor_id = c.buyer_id AND m.message_type = 'user_text'
        AND m.created_at >= c.created_at AND m.created_at < c.created_at + interval '10 minutes'
        AND m.texto LIKE 'Agende una cita para "%" el ' || to_char(c.appointment_date, 'DD/MM')
          || ' a las ' || to_char(c.appointment_start, 'HH24:MI') || '.'
      WHERE c.created_at > limites.desde - interval '10 minutes' AND c.created_at < limites.hasta
      GROUP BY c.id
      HAVING NOT bool_or(m.es_aviso_automatico)
        AND bool_or(m.is_hidden IS FALSE AND m.created_at >= limites.desde AND m.created_at < limites.hasta)
    ) THEN 'avisos_sin_marca' END
  ], NULL)
  FROM (SELECT p_dia::timestamp AT TIME ZONE 'America/Mexico_City' AS desde,
    (p_dia + 1)::timestamp AT TIME ZONE 'America/Mexico_City' AS hasta) limites;
$$;

-- Y la lista de 20261229000200.
CREATE OR REPLACE TRIGGER push_on_notification_pgnet
  AFTER INSERT ON public.notifications
  FOR EACH ROW
  WHEN (NEW.tipo IN ('recordatorio_cita_1d', 'recordatorio_cita_1h', 'solicitud_oferta', 'comunidad_evento_recordatorio'))
  EXECUTE FUNCTION public.call_send_push_on_notification();

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231002500';

COMMIT;
