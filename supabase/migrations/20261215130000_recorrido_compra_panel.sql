-- Recorrido de compra del panel. Solo la señal explícita del CTA inicia el recorrido.
-- Reversión: docs/rollback/20261215130000_recorrido_compra_panel_rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE actividad_panel_privada.compra_configuracion (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  captura_en timestamptz
);
INSERT INTO actividad_panel_privada.compra_configuracion DEFAULT VALUES;

CREATE TABLE actividad_panel_privada.compra_eventos (
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  clave uuid NOT NULL,
  producto_id uuid NOT NULL,
  vendedor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  primero_en timestamptz NOT NULL,
  toque_en timestamptz,
  chat_en timestamptz,
  chat_id uuid,
  PRIMARY KEY (actor_id, clave),
  CHECK (actor_id <> vendedor_id),
  CHECK ((chat_en IS NULL) = (chat_id IS NULL)),
  CHECK (toque_en IS NOT NULL OR chat_en IS NOT NULL)
);
CREATE INDEX compra_eventos_toque_idx ON actividad_panel_privada.compra_eventos (toque_en);
CREATE INDEX compra_eventos_actor_toque_idx ON actividad_panel_privada.compra_eventos (actor_id, toque_en);
CREATE INDEX compra_eventos_primero_idx ON actividad_panel_privada.compra_eventos (primero_en);
CREATE INDEX compra_eventos_vendedor_idx ON actividad_panel_privada.compra_eventos (vendedor_id);

CREATE TABLE actividad_panel_privada.compra_cobertura (
  dia date PRIMARY KEY,
  atestada_en timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE actividad_panel_privada.compra_cohortes (
  inicio date PRIMARY KEY CHECK (extract(isodow FROM inicio) = 1),
  invalidada_en timestamptz,
  tocaron bigint,
  intencion bigint,
  chat bigint,
  CHECK (
    (tocaron IS NULL AND intencion IS NULL AND chat IS NULL)
    OR (tocaron IS NOT NULL AND intencion IS NOT NULL AND chat IS NOT NULL
      AND tocaron >= 5 AND intencion BETWEEN 0 AND tocaron AND chat BETWEEN 0 AND intencion
      AND actividad_panel_privada.conteo_publicable(intencion, tocaron) IS NOT NULL
      AND actividad_panel_privada.conteo_publicable(chat, tocaron) IS NOT NULL
      AND intencion - chat NOT BETWEEN 1 AND 4)
  )
);

ALTER TABLE actividad_panel_privada.compra_configuracion ENABLE ROW LEVEL SECURITY;
ALTER TABLE actividad_panel_privada.compra_eventos ENABLE ROW LEVEL SECURITY;
ALTER TABLE actividad_panel_privada.compra_cobertura ENABLE ROW LEVEL SECURITY;
ALTER TABLE actividad_panel_privada.compra_cohortes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON actividad_panel_privada.compra_configuracion, actividad_panel_privada.compra_eventos,
  actividad_panel_privada.compra_cobertura, actividad_panel_privada.compra_cohortes
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION actividad_panel_privada.compra_cuenta_externa(p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.users u
    JOIN public.profiles p ON p.id = u.id
    WHERE u.id = p_actor AND u.is_anonymous IS FALSE AND p.is_hidden IS FALSE
      AND (u.email_confirmed_at IS NOT NULL OR u.phone_confirmed_at IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM public.cuentas_internas i WHERE i.user_id = u.id)
  );
$$;

-- El hecho de intención es el mensaje persistido, en cualquier estado comercial
-- (pendiente, aceptado o rechazado). El par de participantes puede estar invertido
-- porque el chat se reutiliza en compras futuras en ambos sentidos.
CREATE FUNCTION actividad_panel_privada.compra_intencion(p_actor uuid, p_clave uuid)
RETURNS TABLE (producto_id uuid, vendedor_id uuid, chat_id uuid, creada_en timestamptz, visible boolean)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id, p.creador_id, c.id, m.created_at,
    CASE WHEN c.comprador_id = p_actor THEN
      c.oculto_para_comprador IS FALSE
        AND (c.deleted_at_comprador IS NULL OR m.created_at > c.deleted_at_comprador)
    ELSE c.oculto_para_vendedor IS FALSE
        AND (c.deleted_at_vendedor IS NULL OR m.created_at > c.deleted_at_vendedor)
    END
  FROM public.messages m
  JOIN public.chats c ON c.id = m.chat_id
  JOIN public.products_services p ON p.id = m.publicacion_id
  WHERE m.autor_id = p_actor AND m.clave_idempotencia = p_clave
    AND m.message_type = 'purchase_intent' AND m.is_hidden IS FALSE
    AND p.is_hidden IS FALSE AND p.creador_id <> p_actor
    AND m.intent_snapshot->>'productId' = p.id::text
    AND m.intent_snapshot->>'sellerId' = p.creador_id::text
    AND m.intent_snapshot->>'buyerId' = p_actor::text
    AND ((c.comprador_id = p_actor AND c.vendedor_id = p.creador_id)
      OR (c.vendedor_id = p_actor AND c.comprador_id = p.creador_id));
$$;

CREATE FUNCTION public.registrar_toque_compra_panel(p_clave uuid, p_producto_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor uuid := auth.uid();
  captura timestamptz;
  instante timestamptz;
  vendedor uuid;
BEGIN
  IF p_clave IS NULL OR p_producto_id IS NULL OR actor IS NULL
    OR auth.jwt()->>'is_anonymous' = 'true' THEN
    RETURN false;
  END IF;

  SELECT captura_en INTO captura FROM actividad_panel_privada.compra_configuracion WHERE id FOR SHARE;
  IF captura IS NULL OR NOT actividad_panel_privada.compra_cuenta_externa(actor) THEN
    RETURN false;
  END IF;
  SELECT creador_id INTO vendedor FROM public.products_services
    WHERE id = p_producto_id AND creador_id <> actor AND is_hidden IS FALSE AND estatus = 'disponible';
  IF vendedor IS NULL OR NOT actividad_panel_privada.compra_cuenta_externa(vendedor)
    OR EXISTS (SELECT 1 FROM public.user_blocks b
      WHERE (b.blocker_id, b.blocked_id) IN ((actor, vendedor), (vendedor, actor))) THEN
    RETURN false;
  END IF;

  -- Acotar claves arbitrarias por comprador. La misma clave no consume cupo
  -- de nuevo. Serializar únicamente los toques de esta cuenta.
  PERFORM pg_advisory_xact_lock(hashtextextended('panel:compra:' || actor::text, 0));
  instante := clock_timestamp();
  IF EXISTS (SELECT 1 FROM actividad_panel_privada.compra_eventos e
    WHERE e.actor_id = actor AND e.clave = p_clave AND e.producto_id = p_producto_id
      AND e.vendedor_id = vendedor AND e.toque_en >= captura) THEN
    RETURN true;
  END IF;
  IF (SELECT count(*) FROM actividad_panel_privada.compra_eventos e
    WHERE e.actor_id = actor AND e.toque_en >= instante - interval '24 hours') >= 120 THEN
    RETURN false;
  END IF;

  -- Una apertura ya recibida puede preceder al toque hasta cinco minutos.
  -- No se reutiliza una clave que ya pertenece a otra ficha o a una intención antigua.
  IF EXISTS (SELECT 1 FROM public.messages m
    WHERE m.autor_id = actor AND m.clave_idempotencia = p_clave
      AND (m.publicacion_id IS DISTINCT FROM p_producto_id OR m.created_at < captura
        OR m.created_at < instante - interval '5 minutes')) THEN
    RETURN false;
  END IF;

  INSERT INTO actividad_panel_privada.compra_eventos AS e
    (actor_id, clave, producto_id, vendedor_id, primero_en, toque_en)
    VALUES (actor, p_clave, p_producto_id, vendedor, instante, instante)
    ON CONFLICT (actor_id, clave) DO UPDATE
      SET toque_en = coalesce(e.toque_en, excluded.toque_en),
          primero_en = least(e.primero_en, excluded.primero_en)
      WHERE e.producto_id = excluded.producto_id AND e.vendedor_id = excluded.vendedor_id
        AND e.primero_en >= captura
        AND (e.chat_en IS NULL OR e.toque_en IS NOT NULL OR e.chat_en >= instante - interval '5 minutes');
  RETURN FOUND;
END;
$$;

CREATE FUNCTION public.registrar_chat_compra_panel(p_clave uuid, p_chat_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor uuid := auth.uid();
  captura timestamptz;
  instante timestamptz;
  intencion record;
BEGIN
  IF p_clave IS NULL OR p_chat_id IS NULL OR actor IS NULL
    OR auth.jwt()->>'is_anonymous' = 'true' THEN
    RETURN false;
  END IF;

  SELECT captura_en INTO captura FROM actividad_panel_privada.compra_configuracion WHERE id FOR SHARE;
  IF captura IS NULL OR NOT actividad_panel_privada.compra_cuenta_externa(actor) THEN
    RETURN false;
  END IF;
  instante := clock_timestamp();

  SELECT * INTO intencion FROM actividad_panel_privada.compra_intencion(actor, p_clave) i
    WHERE i.chat_id = p_chat_id AND i.visible IS TRUE AND i.creada_en >= captura
      AND i.creada_en <= instante AND i.creada_en > instante - interval '24 hours 5 minutes';
  IF NOT FOUND OR NOT actividad_panel_privada.compra_cuenta_externa(intencion.vendedor_id)
    OR EXISTS (SELECT 1 FROM public.user_blocks b WHERE (b.blocker_id, b.blocked_id)
      IN ((actor, intencion.vendedor_id), (intencion.vendedor_id, actor))) THEN
    RETURN false;
  END IF;

  INSERT INTO actividad_panel_privada.compra_eventos AS e
    (actor_id, clave, producto_id, vendedor_id, primero_en, chat_en, chat_id)
    VALUES (actor, p_clave, intencion.producto_id, intencion.vendedor_id, instante, instante, p_chat_id)
    ON CONFLICT (actor_id, clave) DO UPDATE
      SET chat_en = coalesce(e.chat_en, excluded.chat_en), chat_id = coalesce(e.chat_id, excluded.chat_id),
          primero_en = least(e.primero_en, excluded.primero_en)
      WHERE e.producto_id = excluded.producto_id AND e.vendedor_id = excluded.vendedor_id
        AND e.primero_en >= captura AND (e.chat_id IS NULL OR e.chat_id = excluded.chat_id)
        AND (e.chat_en IS NOT NULL OR e.toque_en IS NULL OR instante < e.toque_en + interval '24 hours');
  RETURN FOUND;
END;
$$;

-- Los días son civiles de CDMX y el fin es exclusivo. La última semana elegible
-- cambia el martes para disponer del lunes completo de seguimiento tras el corte.
CREATE FUNCTION actividad_panel_privada.compra_inicio_cohorte() RETURNS date
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT date_trunc('week', (statement_timestamp() AT TIME ZONE 'America/Mexico_City')
    - interval '1 day')::date - 7;
$$;

-- Operaciones del propietario de la base. Habilitar una vez comprobadas la captura
-- explícita del CTA, la vista del chat y la purga. Apagar reinicia la ventana de
-- captura continua. Los cortes congelados conservan su identidad si se retiran.
-- SELECT actividad_panel_privada.compra_habilitar_captura(true);
CREATE FUNCTION actividad_panel_privada.compra_habilitar_captura(p_habilitada boolean) RETURNS void
LANGUAGE sql SET search_path = '' AS $$
  UPDATE actividad_panel_privada.compra_configuracion
  SET captura_en = CASE WHEN p_habilitada IS TRUE THEN coalesce(captura_en, clock_timestamp()) END
  WHERE id;
$$;

-- Atestar cada día terminado tras comprobar que el toque y la vista se
-- capturaron todo el día. El cierre exige los siete días y el día de seguimiento.
-- SELECT actividad_panel_privada.compra_atestar_dia(DATE 'YYYY-MM-DD');
CREATE FUNCTION actividad_panel_privada.compra_atestar_dia(p_dia date) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE captura timestamptz;
BEGIN
  SELECT captura_en INTO captura FROM actividad_panel_privada.compra_configuracion WHERE id FOR SHARE;
  IF p_dia IS NULL OR captura IS NULL OR captura > (p_dia::timestamp AT TIME ZONE 'America/Mexico_City')
    OR p_dia >= (clock_timestamp() AT TIME ZONE 'America/Mexico_City')::date THEN
    RAISE EXCEPTION 'Día fuera de la captura completa' USING ERRCODE = '22023';
  END IF;
  INSERT INTO actividad_panel_privada.compra_cobertura (dia) VALUES (p_dia) ON CONFLICT (dia) DO NOTHING;
END;
$$;

-- SELECT actividad_panel_privada.compra_cerrar_cohorte();
-- Una corrección posterior puede retirar el corte marcando invalidada_en.
-- Conservar la fila para impedir publicar comparaciones sobre la misma cohorte.
CREATE FUNCTION actividad_panel_privada.compra_cerrar_cohorte() RETURNS boolean
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  inicio_cohorte date := actividad_panel_privada.compra_inicio_cohorte();
  desde timestamptz := inicio_cohorte::timestamp AT TIME ZONE 'America/Mexico_City';
  hasta timestamptz := (inicio_cohorte + 7)::timestamp AT TIME ZONE 'America/Mexico_City';
  captura timestamptz;
  total_toques bigint;
  total_intenciones bigint;
  total_chats bigint;
BEGIN
  SELECT captura_en INTO captura FROM actividad_panel_privada.compra_configuracion WHERE id FOR UPDATE;
  IF captura IS NULL OR captura > desde OR (SELECT count(*) FROM actividad_panel_privada.compra_cobertura
      WHERE dia >= inicio_cohorte AND dia < inicio_cohorte + 8) <> 8 THEN
    RETURN false;
  END IF;

  IF EXISTS (SELECT 1 FROM actividad_panel_privada.compra_cohortes WHERE inicio = inicio_cohorte) THEN
    RETURN true;
  END IF;

  -- La cohorte se asigna por el primer toque que recibe el servidor.
  -- Permitir cinco minutos de inversión en tránsito y hasta 24 h de seguimiento.
  -- Un chat aislado o una intención sin toque jamás añade una cuenta a la base.
  WITH cuentas AS (
    SELECT e.actor_id, bool_or(i.chat_id IS NOT NULL) AS intencion,
      bool_or(e.chat_id = i.chat_id AND e.chat_en >= i.creada_en
        AND e.chat_en < e.toque_en + interval '24 hours') AS chat
    FROM actividad_panel_privada.compra_eventos e
    JOIN public.products_services p ON p.id = e.producto_id AND p.creador_id = e.vendedor_id
      AND p.is_hidden IS FALSE
    LEFT JOIN LATERAL actividad_panel_privada.compra_intencion(e.actor_id, e.clave) i
      ON i.producto_id = e.producto_id AND i.vendedor_id = e.vendedor_id
      AND i.creada_en >= greatest(captura, e.toque_en - interval '5 minutes')
      AND i.creada_en < e.toque_en + interval '24 hours'
    WHERE e.toque_en >= desde AND e.toque_en < hasta
      AND actividad_panel_privada.compra_cuenta_externa(e.actor_id)
      AND actividad_panel_privada.compra_cuenta_externa(e.vendedor_id)
    GROUP BY e.actor_id
  )
  SELECT count(*), count(*) FILTER (WHERE intencion), count(*) FILTER (WHERE chat)
    INTO total_toques, total_intenciones, total_chats FROM cuentas;

  IF total_toques < 5
    OR actividad_panel_privada.conteo_publicable(total_intenciones, total_toques) IS NULL
    OR actividad_panel_privada.conteo_publicable(total_chats, total_toques) IS NULL
    OR total_intenciones - total_chats BETWEEN 1 AND 4 THEN
    INSERT INTO actividad_panel_privada.compra_cohortes (inicio) VALUES (inicio_cohorte);
  ELSE
    INSERT INTO actividad_panel_privada.compra_cohortes (inicio, tocaron, intencion, chat)
      VALUES (inicio_cohorte, total_toques, total_intenciones, total_chats);
  END IF;
  RETURN true;
END;
$$;

CREATE FUNCTION public.obtener_recorrido_compra_panel() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  inicio_cohorte date := actividad_panel_privada.compra_inicio_cohorte();
  fin_cohorte date := inicio_cohorte + 7;
  cohorte actividad_panel_privada.compra_cohortes%ROWTYPE;
  captura timestamptz;
  respuesta jsonb;
BEGIN
  IF NOT actividad_panel_privada.es_admin_aal2() THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;
  respuesta := jsonb_build_object('inicio', to_char(inicio_cohorte, 'YYYY-MM-DD'),
    'fin', to_char(fin_cohorte, 'YYYY-MM-DD'));

  SELECT captura_en INTO captura FROM actividad_panel_privada.compra_configuracion WHERE id;
  IF captura IS NULL OR captura >= (fin_cohorte::timestamp AT TIME ZONE 'America/Mexico_City') THEN
    RETURN respuesta || jsonb_build_object('estado', 'sin_medicion');
  END IF;

  SELECT * INTO cohorte FROM actividad_panel_privada.compra_cohortes WHERE inicio = inicio_cohorte;
  IF NOT FOUND OR cohorte.invalidada_en IS NOT NULL
    OR captura > (inicio_cohorte::timestamp AT TIME ZONE 'America/Mexico_City') THEN
    RETURN respuesta || jsonb_build_object('estado', 'cobertura_parcial');
  END IF;

  IF cohorte.tocaron IS NULL THEN
    RETURN respuesta || jsonb_build_object('estado', 'muestra_insuficiente');
  END IF;
  RETURN respuesta || jsonb_build_object('estado', 'disponible',
    'tocaron', cohorte.tocaron, 'intencion', cohorte.intencion, 'chat', cohorte.chat);
END;
$$;

-- Sólo se conservan los eventos identificables por 21 días. La cohorte madura
-- siempre queda dentro del plazo, incluso el último día en que se puede cerrar.
-- En entornos sin pg_cron, ejecutar compra_purgar() con el mantenimiento diario.
CREATE FUNCTION actividad_panel_privada.compra_purgar() RETURNS void
LANGUAGE sql SET search_path = '' AS $$
  DELETE FROM actividad_panel_privada.compra_eventos WHERE primero_en < statement_timestamp() - interval '21 days';
  DELETE FROM actividad_panel_privada.compra_cobertura
    WHERE dia < (statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date - 21;
$$;

REVOKE ALL ON FUNCTION actividad_panel_privada.compra_cuenta_externa(uuid),
  actividad_panel_privada.compra_intencion(uuid, uuid), actividad_panel_privada.compra_inicio_cohorte(),
  actividad_panel_privada.compra_habilitar_captura(boolean), actividad_panel_privada.compra_atestar_dia(date),
  actividad_panel_privada.compra_cerrar_cohorte(), actividad_panel_privada.compra_purgar(),
  public.registrar_toque_compra_panel(uuid, uuid), public.registrar_chat_compra_panel(uuid, uuid),
  public.obtener_recorrido_compra_panel() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.registrar_toque_compra_panel(uuid, uuid),
  public.registrar_chat_compra_panel(uuid, uuid), public.obtener_recorrido_compra_panel() TO authenticated;

DO $$
BEGIN
  IF to_regprocedure('cron.schedule(text,text,text)') IS NOT NULL THEN
    PERFORM cron.schedule('vicino-purgar-recorrido-compra', '31 * * * *',
      'SELECT actividad_panel_privada.compra_purgar()');
  END IF;
END;
$$;
COMMIT;
