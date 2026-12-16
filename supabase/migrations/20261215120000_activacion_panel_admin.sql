-- Activación a 7 días del panel administrativo. Cohortes civiles de CDMX.
-- Reversión: docs/rollback/20261215120000_activacion_panel_admin_rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- El escritor interno distingue avisos de sistema que se muestran como texto.
ALTER TABLE public.messages ADD COLUMN es_aviso_automatico boolean NOT NULL DEFAULT false;
-- El flujo de citas escribe con la sesión del remitente y la policy existente.
-- La marca se permite sólo al insertar; sirve exclusivamente para excluir el aviso.
GRANT INSERT (es_aviso_automatico) ON public.messages TO authenticated;

CREATE TABLE actividad_panel_privada.activacion_configuracion (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  captura_en timestamptz
);

CREATE TABLE actividad_panel_privada.activacion_cobertura (
  dia date PRIMARY KEY,
  atestada_en timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE actividad_panel_privada.activacion_primera_publicacion (
  usuario_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  publicada_en timestamptz NOT NULL
);
CREATE INDEX activacion_primera_publicacion_fecha_idx
  ON actividad_panel_privada.activacion_primera_publicacion (publicada_en);

CREATE TABLE actividad_panel_privada.activacion_cohortes (
  inicio date PRIMARY KEY CHECK (extract(isodow FROM inicio) = 1),
  estado text NOT NULL,
  invalidada_en timestamptz,
  activadas bigint,
  altas bigint,
  CHECK (
    (estado = 'disponible' AND activadas IS NOT NULL AND altas IS NOT NULL
      AND altas >= 5 AND activadas BETWEEN 0 AND altas
      AND actividad_panel_privada.conteo_publicable(activadas, altas) IS NOT NULL)
    OR (estado = 'muestra_insuficiente' AND activadas IS NULL AND altas IS NULL)
  )
);

ALTER TABLE actividad_panel_privada.activacion_configuracion ENABLE ROW LEVEL SECURITY;
ALTER TABLE actividad_panel_privada.activacion_cobertura ENABLE ROW LEVEL SECURITY;
ALTER TABLE actividad_panel_privada.activacion_primera_publicacion ENABLE ROW LEVEL SECURITY;
ALTER TABLE actividad_panel_privada.activacion_cohortes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON actividad_panel_privada.activacion_configuracion, actividad_panel_privada.activacion_cobertura,
  actividad_panel_privada.activacion_primera_publicacion, actividad_panel_privada.activacion_cohortes
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION actividad_panel_privada.activacion_registrar_publicacion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE instante timestamptz := clock_timestamp();
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.estatus = 'disponible' AND OLD.is_hidden IS FALSE THEN
      RETURN NEW;
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM actividad_panel_privada.activacion_configuracion WHERE id AND captura_en <= instante)
    AND EXISTS (SELECT 1 FROM auth.users u JOIN public.profiles p ON p.id = u.id
      WHERE u.id = NEW.creador_id AND p.is_hidden IS FALSE AND u.is_anonymous IS FALSE
        AND u.created_at <= instante AND instante < u.created_at + interval '168 hours'
        AND NOT EXISTS (SELECT 1 FROM public.cuentas_internas i WHERE i.user_id = u.id)) THEN
    INSERT INTO actividad_panel_privada.activacion_primera_publicacion AS primera (usuario_id, publicada_en)
      VALUES (NEW.creador_id, instante)
      ON CONFLICT (usuario_id) DO UPDATE SET publicada_en = excluded.publicada_en
        WHERE excluded.publicada_en < primera.publicada_en;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER activacion_registrar_publicacion
  AFTER INSERT OR UPDATE OF estatus, is_hidden ON public.products_services
  FOR EACH ROW WHEN (NEW.estatus = 'disponible' AND NEW.is_hidden IS FALSE)
  EXECUTE FUNCTION actividad_panel_privada.activacion_registrar_publicacion();

CREATE FUNCTION actividad_panel_privada.activacion_inicio_cohorte() RETURNS date
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT date_trunc('week', statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date - 14;
$$;

CREATE FUNCTION actividad_panel_privada.activacion_dia_inicial() RETURNS date
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT local_en::date + (local_en <> date_trunc('day', local_en))::integer
    FROM (
      SELECT captura_en AT TIME ZONE 'America/Mexico_City' AS local_en
      FROM actividad_panel_privada.activacion_configuracion WHERE id
    ) captura;
$$;

-- Habilitar desde el Dashboard después de comprobar el escritor de avisos de cita.
CREATE FUNCTION actividad_panel_privada.activacion_habilitar_captura(p_habilitada boolean) RETURNS void
LANGUAGE sql SET search_path = '' AS $$
  UPDATE actividad_panel_privada.activacion_configuracion
  SET captura_en = CASE WHEN p_habilitada IS TRUE THEN coalesce(captura_en, clock_timestamp()) END
  WHERE id;
$$;

-- Operación deliberada del propietario de BD. Atestar cada día terminado tras
-- verificar cobertura de altas, mensajes y publicaciones durante el día completo,
-- incluyendo la versión que identifica avisos automáticos.
-- SELECT actividad_panel_privada.activacion_atestar_dia(DATE 'YYYY-MM-DD');
CREATE FUNCTION actividad_panel_privada.activacion_atestar_dia(p_dia date) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF p_dia IS NULL
    OR NOT coalesce(p_dia >= actividad_panel_privada.activacion_dia_inicial(), false)
    OR p_dia >= (statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date THEN
    RAISE EXCEPTION 'Día fuera de la captura completa' USING ERRCODE = '22023';
  END IF;
  INSERT INTO actividad_panel_privada.activacion_cobertura (dia)
    VALUES (p_dia) ON CONFLICT (dia) DO NOTHING;
END;
$$;

-- Ejecutar tras verificar los catorce días del último corte maduro.
-- SELECT actividad_panel_privada.activacion_cerrar_cohorte();
-- La elegibilidad se fija al cerrar, incluso si luego se eliminan o moderan filas
-- o cambia el registro de cuentas internas. Ante una corrección necesaria,
-- retirar la salida sin volver a calcularla:
-- UPDATE actividad_panel_privada.activacion_cohortes SET invalidada_en = clock_timestamp()
-- WHERE inicio = actividad_panel_privada.activacion_inicio_cohorte();
-- Conservar la fila retirada para impedir una segunda publicación del mismo corte.
CREATE FUNCTION actividad_panel_privada.activacion_cerrar_cohorte() RETURNS boolean
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  inicio_cohorte date := actividad_panel_privada.activacion_inicio_cohorte();
  desde timestamptz := inicio_cohorte::timestamp AT TIME ZONE 'America/Mexico_City';
  hasta timestamptz := (inicio_cohorte + 7)::timestamp AT TIME ZONE 'America/Mexico_City';
  total_altas bigint;
  total_activadas bigint;
BEGIN
  IF NOT coalesce(inicio_cohorte >= actividad_panel_privada.activacion_dia_inicial(), false)
    OR (SELECT count(*) FROM actividad_panel_privada.activacion_cobertura
        WHERE dia >= inicio_cohorte AND dia < inicio_cohorte + 14) <> 14 THEN
    RETURN false;
  END IF;

  IF EXISTS (SELECT 1 FROM actividad_panel_privada.activacion_cohortes WHERE inicio = inicio_cohorte) THEN
    RETURN true;
  END IF;

  WITH externas AS NOT MATERIALIZED (
    SELECT u.id, u.created_at AS alta
    FROM auth.users u
    JOIN public.profiles p ON p.id = u.id
    WHERE p.is_hidden IS FALSE AND u.is_anonymous IS FALSE
      AND (u.email_confirmed_at IS NOT NULL OR u.phone_confirmed_at IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM public.cuentas_internas i WHERE i.user_id = u.id)
  )
  SELECT count(*), count(*) FILTER (WHERE primera.usuario_id IS NOT NULL OR EXISTS (
    SELECT 1
    FROM public.messages m
    JOIN public.chats c ON c.id = m.chat_id
    JOIN externas contraparte ON contraparte.id = CASE
      WHEN e.id = c.comprador_id THEN c.vendedor_id
      WHEN e.id = c.vendedor_id THEN c.comprador_id
    END
    WHERE m.autor_id = e.id AND contraparte.id <> e.id
      AND m.created_at >= e.alta AND m.created_at < e.alta + interval '168 hours'
      AND m.is_hidden IS FALSE AND m.es_aviso_automatico IS FALSE
      AND (
        m.message_type = 'user_text'
        OR (m.message_type = 'purchase_intent'
          AND m.intent_snapshot->>'buyerId' = e.id::text
          AND m.intent_snapshot->>'sellerId' = contraparte.id::text
          AND m.intent_snapshot->>'productId' IS NOT NULL)
      )
  )) INTO total_altas, total_activadas
  FROM externas e
  LEFT JOIN actividad_panel_privada.activacion_primera_publicacion primera
    ON primera.usuario_id = e.id
    AND primera.publicada_en >= e.alta AND primera.publicada_en < e.alta + interval '168 hours'
  WHERE e.alta >= desde AND e.alta < hasta;

  IF total_altas < 5 OR actividad_panel_privada.conteo_publicable(total_activadas, total_altas) IS NULL THEN
    INSERT INTO actividad_panel_privada.activacion_cohortes (inicio, estado)
      VALUES (inicio_cohorte, 'muestra_insuficiente') ON CONFLICT (inicio) DO NOTHING;
  ELSE
    INSERT INTO actividad_panel_privada.activacion_cohortes (inicio, estado, activadas, altas)
      VALUES (inicio_cohorte, 'disponible', total_activadas, total_altas) ON CONFLICT (inicio) DO NOTHING;
  END IF;
  RETURN true;
END;
$$;

CREATE FUNCTION public.obtener_activacion_panel() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  inicio_cohorte date := actividad_panel_privada.activacion_inicio_cohorte();
  cohorte actividad_panel_privada.activacion_cohortes%ROWTYPE;
  respuesta jsonb;
BEGIN
  IF NOT actividad_panel_privada.es_admin_aal2() THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;

  respuesta := jsonb_build_object('inicio', to_char(inicio_cohorte, 'YYYY-MM-DD'),
    'fin', to_char(inicio_cohorte + 7, 'YYYY-MM-DD'));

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

-- Retener hechos individuales durante el plazo completo de cálculo semanal.
CREATE FUNCTION actividad_panel_privada.activacion_purgar() RETURNS void
LANGUAGE sql SET search_path = '' AS $$
  DELETE FROM actividad_panel_privada.activacion_primera_publicacion
    WHERE publicada_en < statement_timestamp() - interval '21 days';
  DELETE FROM actividad_panel_privada.activacion_cobertura
    WHERE dia < (statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date - 21;
$$;

REVOKE ALL ON FUNCTION actividad_panel_privada.activacion_registrar_publicacion(),
  actividad_panel_privada.activacion_inicio_cohorte(), actividad_panel_privada.activacion_dia_inicial(),
  actividad_panel_privada.activacion_habilitar_captura(boolean), actividad_panel_privada.activacion_purgar(),
  actividad_panel_privada.activacion_atestar_dia(date), actividad_panel_privada.activacion_cerrar_cohorte(),
  public.obtener_activacion_panel() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.obtener_activacion_panel() TO authenticated;

INSERT INTO actividad_panel_privada.activacion_configuracion DEFAULT VALUES;
DO $$
BEGIN
  IF to_regprocedure('cron.schedule(text,text,text)') IS NOT NULL THEN
    PERFORM cron.schedule('vicino-purgar-activacion-panel', '32 * * * *',
      'SELECT actividad_panel_privada.activacion_purgar()');
  END IF;
END;
$$;
COMMIT;
