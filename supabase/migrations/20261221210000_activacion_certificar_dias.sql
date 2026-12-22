-- Certifica solo los días de Activación a 7 días y cierra la cohorte madura.
--
-- 20261215120000 deja las dos operaciones a mano: atestar cada día terminado y
-- cerrar el corte dentro de su semana. Un corte necesita 14 días certificados y
-- solo se puede cerrar de lunes a domingo; si nadie lo hace, se pierde.
--
-- Cada hora se revisan los días terminados que faltan y que todavía cuentan para
-- un corte. El que pasa la revisión se certifica con activacion_atestar_dia; el
-- que no, se queda sin certificar y el panel dice desde qué día y por qué.
--
-- Revisar un día a mano:   SELECT actividad_panel_privada.activacion_revisar_dia(DATE 'AAAA-MM-DD');
-- Certificarlo igualmente: SELECT actividad_panel_privada.activacion_atestar_dia(DATE 'AAAA-MM-DD');
-- Apagar la tarea:         SELECT cron.unschedule('vicino-certificar-activacion-panel');
-- Reversión: docs/rollback/20261221210000_activacion_certificar_dias_rollback.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

-- La función del panel se reemplaza a partir de este cuerpo. Si en la base hay
-- otro, alguien la cambió después y hay que mirarlo antes. No cuenta espacios:
-- el SQL Editor los altera al pegar.
DO $$
BEGIN
  IF (SELECT md5(regexp_replace(prosrc, '\s+', '', 'g')) FROM pg_catalog.pg_proc
      WHERE oid = 'public.obtener_activacion_panel()'::regprocedure) <> '38977694803c050522bfb4ef0e0d2720' THEN
    RAISE EXCEPTION 'obtener_activacion_panel() cambió en la base: revisarla antes de reemplazarla';
  END IF;
END;
$$;

-- Motivos por los que un día no se puede dar por medido. Vacío: se puede certificar.
-- Altas y mensajes se leen de sus propias tablas; lo que puede faltar es el perfil
-- del alta, el registro de la primera publicación o la marca del aviso de cita.
CREATE FUNCTION actividad_panel_privada.activacion_revisar_dia(p_dia date) RETURNS text[]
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
        AND NOT EXISTS (SELECT 1 FROM actividad_panel_privada.activacion_primera_publicacion a WHERE a.usuario_id = u.id)
    ) THEN 'publicaciones_sin_registro' END,
    -- El texto que escribe avisarCitaEnChat al guardar una cita; la prueba lo compara con
    -- el código. Se exige la cita y que no esté además el aviso marcado: si no, cualquiera
    -- que teclee o copie ese texto bloquearía el día.
    CASE WHEN EXISTS (
      SELECT 1 FROM public.appointments c
      JOIN public.messages m ON m.autor_id = c.buyer_id
        AND m.created_at >= c.created_at AND m.created_at < c.created_at + interval '10 minutes'
      WHERE c.created_at > limites.desde - interval '10 minutes' AND c.created_at < limites.hasta
        AND m.created_at >= limites.desde AND m.created_at < limites.hasta
        AND m.message_type = 'user_text' AND m.is_hidden IS FALSE
        AND m.texto LIKE 'Agende una cita para "%" el ' || to_char(c.appointment_date, 'DD/MM')
          || ' a las ' || to_char(c.appointment_start, 'HH24:MI') || '.'
        AND NOT EXISTS (SELECT 1 FROM public.messages g
          WHERE g.autor_id = m.autor_id AND g.texto = m.texto AND g.es_aviso_automatico)
    ) THEN 'avisos_sin_marca' END
  ], NULL)
  FROM (SELECT p_dia::timestamp AT TIME ZONE 'America/Mexico_City' AS desde,
    (p_dia + 1)::timestamp AT TIME ZONE 'America/Mexico_City' AS hasta) limites;
$$;

-- Días terminados sin certificar que aún cuentan para el corte vigente o el siguiente.
CREATE FUNCTION actividad_panel_privada.activacion_dias_pendientes() RETURNS TABLE (dia date, motivos text[])
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT d::date, actividad_panel_privada.activacion_revisar_dia(d::date)
  FROM generate_series(actividad_panel_privada.activacion_inicio_cohorte()::timestamp,
    (statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date - interval '1 day', interval '1 day') AS d
  WHERE d::date >= actividad_panel_privada.activacion_dia_inicial()
    AND NOT EXISTS (SELECT 1 FROM actividad_panel_privada.activacion_cobertura c WHERE c.dia = d::date);
$$;

CREATE FUNCTION actividad_panel_privada.activacion_certificar_dias() RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM actividad_panel_privada.activacion_atestar_dia(p.dia)
    FROM actividad_panel_privada.activacion_dias_pendientes() p
    WHERE cardinality(p.motivos) = 0;
  -- No hace nada si faltan días y no recalcula un corte ya cerrado o retirado.
  PERFORM actividad_panel_privada.activacion_cerrar_cohorte();
END;
$$;

-- Lo que el panel dice de la certificación. Un día que pasa la revisión y sigue sin
-- certificar es que la tarea no corre; el de ayer todavía puede esperar su pasada.
CREATE FUNCTION actividad_panel_privada.activacion_estado_certificacion() RETURNS jsonb
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH faltan AS (
    SELECT p.dia, CASE WHEN cardinality(p.motivos) > 0 THEN p.motivos ELSE ARRAY['tarea_detenida'] END AS motivos
    FROM actividad_panel_privada.activacion_dias_pendientes() p
    WHERE cardinality(p.motivos) > 0
      OR p.dia < (statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date - 1
  )
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'hasta', (SELECT max(c.dia) FROM actividad_panel_privada.activacion_cobertura c),
    'pendientes', (SELECT count(*) FROM faltan),
    'desde', (SELECT min(f.dia) FROM faltan f),
    'motivos', coalesce((SELECT jsonb_agg(DISTINCT m.motivo) FROM faltan f, unnest(f.motivos) AS m(motivo)), '[]'::jsonb)))
  FROM actividad_panel_privada.activacion_configuracion c WHERE c.id AND c.captura_en IS NOT NULL;
$$;

-- Solo cambia la primera asignación de respuesta: agrega certificacion.
CREATE OR REPLACE FUNCTION public.obtener_activacion_panel() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  inicio_cohorte date := actividad_panel_privada.activacion_inicio_cohorte();
  cohorte actividad_panel_privada.activacion_cohortes%ROWTYPE;
  respuesta jsonb;
BEGIN
  IF NOT actividad_panel_privada.es_admin_aal2() THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;

  respuesta := jsonb_strip_nulls(jsonb_build_object('inicio', to_char(inicio_cohorte, 'YYYY-MM-DD'),
    'fin', to_char(inicio_cohorte + 7, 'YYYY-MM-DD'),
    'certificacion', actividad_panel_privada.activacion_estado_certificacion()));

  IF NOT coalesce(inicio_cohorte >= actividad_panel_privada.activacion_dia_inicial(), false) THEN
    RETURN respuesta || jsonb_build_object('estado', 'sin_medicion');
  END IF;

  SELECT * INTO cohorte FROM actividad_panel_privada.activacion_cohortes WHERE inicio = inicio_cohorte;
  IF FOUND THEN
    IF cohorte.invalidada_en IS NOT NULL THEN
      RETURN respuesta || jsonb_build_object('estado', 'cobertura_parcial');
    END IF;
    respuesta := respuesta || jsonb_build_object('estado', cohorte.estado);
    IF cohorte.estado = 'disponible' THEN
      respuesta := respuesta || jsonb_build_object('activadas', cohorte.activadas, 'altas', cohorte.altas);
    END IF;
    RETURN respuesta;
  END IF;

  RETURN respuesta || jsonb_build_object('estado', CASE WHEN EXISTS (
    SELECT 1 FROM actividad_panel_privada.activacion_cobertura WHERE dia >= inicio_cohorte AND dia < inicio_cohorte + 14
  ) THEN 'cobertura_parcial' ELSE 'sin_medicion' END);
END;
$$;

REVOKE ALL ON FUNCTION actividad_panel_privada.activacion_revisar_dia(date),
  actividad_panel_privada.activacion_dias_pendientes(), actividad_panel_privada.activacion_certificar_dias(),
  actividad_panel_privada.activacion_estado_certificacion() FROM PUBLIC, anon, authenticated, service_role;

DO $$
BEGIN
  IF to_regprocedure('cron.schedule(text,text,text)') IS NOT NULL THEN
    PERFORM cron.schedule('vicino-certificar-activacion-panel', '37 * * * *',
      'SELECT actividad_panel_privada.activacion_certificar_dias()');
  END IF;
END;
$$;
COMMIT;
