-- Presencia por documento para el agregado exacto de Activos ahora.
-- Reversión: docs/rollback/20261215160000_presencia_viva_panel_rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE actividad_panel_privada.presencia_sesiones (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  sesion_id uuid NOT NULL,
  orden integer NOT NULL CHECK (orden > 0),
  en_primer_plano boolean NOT NULL,
  actualizada_en timestamptz NOT NULL,
  PRIMARY KEY (user_id, sesion_id)
);
CREATE INDEX presencia_sesiones_en_idx
  ON actividad_panel_privada.presencia_sesiones (actualizada_en);

ALTER TABLE actividad_panel_privada.presencia_sesiones ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON actividad_panel_privada.presencia_sesiones FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.actualizar_presencia_panel(
  p_sesion_id uuid, p_orden integer, p_en_primer_plano boolean
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor uuid := auth.uid();
  iniciada boolean;
BEGIN
  IF actor IS NULL OR auth.jwt()->>'is_anonymous' = 'true'
    OR p_sesion_id IS NULL OR p_orden IS NULL OR p_orden <= 0 OR p_en_primer_plano IS NULL THEN
    RETURN false;
  END IF;

  SELECT presencia_iniciada INTO iniciada
    FROM actividad_panel_privada.configuracion WHERE id AND presencia_habilitada;
  IF NOT FOUND
    OR NOT EXISTS (
      SELECT 1 FROM auth.users u JOIN public.profiles p ON p.id = u.id
      WHERE u.id = actor AND u.is_anonymous IS FALSE
    )
    OR EXISTS (SELECT 1 FROM public.cuentas_internas WHERE user_id = actor AND tipo <> 'equipo') THEN
    RETURN false;
  END IF;

  PERFORM 1 FROM actividad_panel_privada.presencia_sesiones
    WHERE user_id = actor AND sesion_id = p_sesion_id FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('panel:presencia:' || actor::text, 0));
    IF (SELECT count(*) FROM actividad_panel_privada.presencia_sesiones WHERE user_id = actor AND sesion_id <> p_sesion_id) >= 96 THEN
      RETURN false;
    END IF;
  END IF;

  -- Una salida conserva el último orden para descartar pulsos atrasados.
  INSERT INTO actividad_panel_privada.presencia_sesiones AS anterior
    (user_id, sesion_id, orden, en_primer_plano, actualizada_en)
  VALUES (actor, p_sesion_id, p_orden, p_en_primer_plano, clock_timestamp())
  ON CONFLICT (user_id, sesion_id) DO UPDATE
    SET orden = excluded.orden,
        en_primer_plano = excluded.en_primer_plano,
        actualizada_en = clock_timestamp()
    WHERE anterior.orden < excluded.orden;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF p_en_primer_plano AND NOT iniciada THEN
    UPDATE actividad_panel_privada.configuracion SET presencia_iniciada = true
      WHERE id AND presencia_habilitada AND NOT presencia_iniciada;
  END IF;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.actualizar_presencia_panel(uuid, integer, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.actualizar_presencia_panel(uuid, integer, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.obtener_presencia_panel() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  corte timestamptz := statement_timestamp();
  activos bigint;
BEGIN
  IF NOT actividad_panel_privada.es_admin_aal2() THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM actividad_panel_privada.configuracion WHERE id AND presencia_habilitada AND presencia_iniciada
  ) THEN
    RETURN jsonb_build_object('estado', 'sin_medicion');
  END IF;

  -- La señal anterior carece de documento. Conservar su TTL permite contar
  -- un dispositivo anterior aunque otro dispositivo de la misma cuenta ya use sesiones.
  WITH presentes AS (
    SELECT s.user_id FROM actividad_panel_privada.presencia_sesiones s
    WHERE s.en_primer_plano AND s.actualizada_en > corte - interval '24 seconds' AND s.actualizada_en <= corte
    UNION
    SELECT p.user_id FROM actividad_panel_privada.presencia p
    WHERE p.vista_en >= corte - interval '60 seconds' AND p.vista_en <= corte
  )
  SELECT count(*) INTO activos
  FROM presentes a
  JOIN public.profiles p ON p.id = a.user_id
  JOIN auth.users u ON u.id = a.user_id
  WHERE u.is_anonymous IS FALSE
    AND NOT EXISTS (SELECT 1 FROM public.cuentas_internas i WHERE i.user_id = a.user_id AND i.tipo <> 'equipo');

  -- El conteo exacto se autoriza sólo para la presencia actual. El historial
  -- y las demás métricas conservan su protección de muestras pequeñas.
  RETURN jsonb_build_object('estado', 'disponible', 'total', activos);
END;
$$;

-- Mantener el trabajo horario y la retención de dos horas, incluida la salida.
CREATE OR REPLACE FUNCTION actividad_panel_privada.purgar_presencia() RETURNS void
LANGUAGE sql SET search_path = '' AS $$
  DELETE FROM actividad_panel_privada.presencia WHERE vista_en < statement_timestamp() - interval '2 hours';
  DELETE FROM actividad_panel_privada.presencia_sesiones
    WHERE actualizada_en < statement_timestamp() - interval '2 hours';
$$;

COMMIT;
