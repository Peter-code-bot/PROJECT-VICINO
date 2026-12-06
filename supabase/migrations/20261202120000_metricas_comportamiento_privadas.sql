-- Local implementation, additive. No telemetry is enabled by this migration.
-- Read panels use a single closed Monday/Sunday CDMX block, matured 168h.
-- Visual signals are device claims, never evidence of a sale or human attention.
-- Rollback: docs/rollback/20261202120000_metricas_comportamiento_privadas_rollback.sql
CREATE SCHEMA IF NOT EXISTS metricas_privadas;
REVOKE ALL ON SCHEMA metricas_privadas FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA metricas_privadas TO service_role;

CREATE TABLE metricas_privadas.configuracion (
  id boolean PRIMARY KEY DEFAULT true CHECK(id),
  captura boolean NOT NULL DEFAULT false,
  panel boolean NOT NULL DEFAULT false,
  inicio timestamptz NOT NULL DEFAULT now()
);
INSERT INTO metricas_privadas.configuracion DEFAULT VALUES;
CREATE TABLE metricas_privadas.piloto_vendedores (
  vendedor_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE
);
CREATE TABLE metricas_privadas.cobertura (
  metrica text NOT NULL CHECK(metrica IN ('visual','visita','alta','dominio')),
  plataforma text NOT NULL CHECK(plataforma IN ('web','ios','android','todas')),
  dia date NOT NULL,
  completa boolean NOT NULL DEFAULT false,
  PRIMARY KEY(metrica,plataforma,dia)
);
CREATE TABLE metricas_privadas.sesiones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  creada_en timestamptz NOT NULL DEFAULT now(),
  vence_en timestamptz NOT NULL DEFAULT now()+interval '30 minutes'
);
CREATE INDEX ON metricas_privadas.sesiones(actor,vence_en);
CREATE TABLE metricas_privadas.senales (
  id uuid PRIMARY KEY,
  actor uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  publicacion_id uuid NOT NULL REFERENCES public.products_services(id) ON DELETE CASCADE,
  vendedor_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  sesion_id uuid REFERENCES metricas_privadas.sesiones(id) ON DELETE SET NULL,
  evento text NOT NULL CHECK(evento IN ('explore_impression','listing_open')),
  superficie text NOT NULL,
  exposicion_id uuid REFERENCES metricas_privadas.senales(id) ON DELETE SET NULL,
  recibida_en timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CHECK(version=1)
);
CREATE UNIQUE INDEX senales_impresion_negocio ON metricas_privadas.senales(actor,publicacion_id,superficie,sesion_id)
  WHERE evento='explore_impression';
CREATE INDEX ON metricas_privadas.senales(vendedor_id,recibida_en);
CREATE INDEX ON metricas_privadas.senales(recibida_en);
CREATE INDEX ON metricas_privadas.senales(publicacion_id,recibida_en);
CREATE INDEX ON metricas_privadas.senales(exposicion_id) WHERE exposicion_id IS NOT NULL;
CREATE INDEX ON metricas_privadas.senales(sesion_id) WHERE sesion_id IS NOT NULL;
CREATE INDEX ON metricas_privadas.senales(actor,publicacion_id,recibida_en);
CREATE TABLE metricas_privadas.episodios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  publicacion_id uuid NOT NULL REFERENCES public.products_services(id) ON DELETE CASCADE,
  vendedor_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  origen text NOT NULL CHECK(origen IN ('explorar','ficha')),
  inicio timestamptz NOT NULL,
  fin timestamptz NOT NULL,
  apertura_en timestamptz,
  contacto_en timestamptz,
  respuesta_en timestamptz,
  venta_en timestamptz,
  CHECK(fin=inicio+interval '168 hours')
);
CREATE INDEX ON metricas_privadas.episodios(actor,publicacion_id,origen,inicio DESC);
CREATE INDEX ON metricas_privadas.episodios(vendedor_id,inicio);
CREATE INDEX ON metricas_privadas.episodios(inicio);
CREATE TABLE metricas_privadas.contextos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  comprador uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  vendedor uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  publicacion_id uuid NOT NULL REFERENCES public.products_services(id) ON DELETE CASCADE,
  chat_id uuid NOT NULL REFERENCES public.chats(id) ON DELETE CASCADE,
  creada_en timestamptz NOT NULL DEFAULT now(),
  vence_en timestamptz NOT NULL DEFAULT now()+interval '168 hours',
  contacto_en timestamptz,
  respuesta_en timestamptz,
  primer_mensaje uuid UNIQUE REFERENCES public.messages(id) ON DELETE SET NULL,
  CHECK(comprador<>vendedor)
);
CREATE INDEX ON metricas_privadas.contextos(chat_id,publicacion_id,comprador,contacto_en);
CREATE INDEX ON metricas_privadas.contextos(creada_en);
CREATE TABLE metricas_privadas.hechos (
  tipo text NOT NULL CHECK(tipo IN ('favorito','contacto','respuesta','venta')),
  clave uuid NOT NULL,
  actor uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  vendedor_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  publicacion_id uuid NOT NULL REFERENCES public.products_services(id) ON DELETE CASCADE,
  ocurrio_en timestamptz NOT NULL,
  contexto_id uuid REFERENCES metricas_privadas.contextos(id) ON DELETE SET NULL,
  cantidad integer,
  monto numeric,
  PRIMARY KEY(tipo,clave)
);
CREATE INDEX ON metricas_privadas.hechos(vendedor_id,ocurrio_en);
CREATE INDEX ON metricas_privadas.hechos(ocurrio_en);
CREATE INDEX ON metricas_privadas.hechos(actor,publicacion_id,tipo,ocurrio_en);
CREATE TABLE metricas_privadas.campanas (
  codigo text PRIMARY KEY CHECK(codigo ~ '^[A-Za-z0-9_-]{12,64}$'),
  canal text NOT NULL CHECK(canal IN ('whatsapp','instagram','fisico','otro')),
  medio text NOT NULL CHECK(medio IN ('enlace','qr')),
  activa boolean NOT NULL DEFAULT false,
  desde timestamptz NOT NULL DEFAULT now(),
  hasta timestamptz NOT NULL,
  CHECK(hasta>desde)
);
CREATE TABLE metricas_privadas.tokens_origen (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo text NOT NULL REFERENCES metricas_privadas.campanas(codigo) ON DELETE CASCADE,
  observada_en timestamptz NOT NULL DEFAULT now(),
  vence_en timestamptz NOT NULL DEFAULT now()+interval '7 days'
);
CREATE INDEX ON metricas_privadas.tokens_origen(observada_en);
CREATE TABLE metricas_privadas.origen_altas (
  usuario_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  token uuid UNIQUE REFERENCES metricas_privadas.tokens_origen(id) ON DELETE SET NULL,
  codigo text NOT NULL,
  canal text NOT NULL,
  medio text NOT NULL,
  registrada_en timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE metricas_privadas.auditoria (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  accion text NOT NULL,
  fecha timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE metricas_privadas.publicaciones_cerradas (
  ambito text NOT NULL,
  semana timestamptz NOT NULL,
  contenido jsonb,
  rol_publicado bigint,
  revocada boolean NOT NULL DEFAULT false,
  publicada_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(ambito,semana)
);

-- No inherited public access: private schema plus RLS plus explicit privileges.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['configuracion','piloto_vendedores','cobertura','sesiones','senales','episodios','contextos','hechos','campanas','tokens_origen','origen_altas','auditoria','publicaciones_cerradas'] LOOP
    EXECUTE format('ALTER TABLE metricas_privadas.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON metricas_privadas.%I FROM PUBLIC,anon,authenticated',t);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON metricas_privadas.%I TO service_role',t);
  END LOOP;
END $$;

CREATE TABLE metricas_privadas.salud (
  dia date NOT NULL,
  metrica text NOT NULL,
  fallos bigint NOT NULL DEFAULT 0,
  PRIMARY KEY(dia,metrica)
);
ALTER TABLE metricas_privadas.salud ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON metricas_privadas.salud FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON metricas_privadas.salud TO service_role;
CREATE FUNCTION metricas_privadas.fallo(p_metrica text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN
  INSERT INTO metricas_privadas.salud(dia,metrica,fallos)
    VALUES((now() AT TIME ZONE 'America/Mexico_City')::date,p_metrica,1)
    ON CONFLICT(dia,metrica) DO UPDATE SET fallos=metricas_privadas.salud.fallos+1;
  UPDATE metricas_privadas.cobertura SET completa=false
    WHERE dia=(now() AT TIME ZONE 'America/Mexico_City')::date AND metrica='dominio';
  EXCEPTION WHEN OTHERS THEN NULL; -- optional analytics must never roll back a domain write
END $$;

ALTER TABLE public.messages ADD COLUMN metricas_contexto_id uuid;
ALTER TABLE public.messages ADD COLUMN metricas_respuesta_a uuid REFERENCES public.messages(id) ON DELETE SET NULL;
CREATE INDEX metricas_messages_contexto ON public.messages(metricas_contexto_id) WHERE metricas_contexto_id IS NOT NULL;
GRANT SELECT(metricas_contexto_id,metricas_respuesta_a),INSERT(metricas_contexto_id,metricas_respuesta_a) ON public.messages TO authenticated;
CREATE FUNCTION metricas_privadas.captura_activa() RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT (SELECT captura FROM metricas_privadas.configuracion WHERE id) IS TRUE;
$$;
CREATE FUNCTION metricas_privadas.externa(p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT p_actor IS NOT NULL
    AND EXISTS(SELECT 1 FROM auth.users u JOIN public.profiles p ON p.id=u.id
      WHERE u.id=p_actor AND NOT p.is_hidden AND (u.email_confirmed_at IS NOT NULL OR u.phone_confirmed_at IS NOT NULL))
    AND NOT EXISTS(SELECT 1 FROM public.cuentas_internas c WHERE c.user_id=p_actor);
$$;
CREATE FUNCTION metricas_privadas.permitida(p_actor uuid,p_publicacion uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT metricas_privadas.externa(p_actor) AND EXISTS(
    SELECT 1 FROM public.products_services p JOIN public.profiles v ON v.id=p.creador_id
    JOIN metricas_privadas.piloto_vendedores pv ON pv.vendedor_id=v.id
    WHERE p.id=p_publicacion AND p.creador_id<>p_actor AND p.estatus='disponible'
      AND NOT p.is_hidden AND NOT v.is_hidden AND metricas_privadas.externa(v.id)
      AND NOT EXISTS(SELECT 1 FROM public.user_blocks b WHERE
        (b.blocker_id=p_actor AND b.blocked_id=v.id) OR (b.blocked_id=p_actor AND b.blocker_id=v.id)));
$$;
CREATE FUNCTION metricas_privadas.episodio(p_actor uuid,p_publicacion uuid,p_origen text,p_en timestamptz) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE e uuid; BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('metricas:episodio:'||p_actor::text||p_publicacion::text||p_origen,0));
  SELECT id INTO e FROM metricas_privadas.episodios WHERE actor=p_actor AND publicacion_id=p_publicacion
    AND origen=p_origen AND inicio<=p_en AND fin>p_en ORDER BY inicio DESC LIMIT 1;
  IF e IS NULL THEN
    INSERT INTO metricas_privadas.episodios(actor,publicacion_id,vendedor_id,origen,inicio,fin,apertura_en)
      SELECT p_actor,p.id,p.creador_id,p_origen,p_en,p_en+interval '168 hours',CASE WHEN p_origen='ficha' THEN p_en END
      FROM public.products_services p WHERE p.id=p_publicacion RETURNING id INTO e;
  END IF;
  RETURN e;
END $$;

CREATE FUNCTION public.crear_contexto_consulta_metricas(p_chat_id uuid,p_publicacion_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); c metricas_privadas.contextos; BEGIN
  IF NOT metricas_privadas.captura_activa() THEN
    RETURN jsonb_build_object('contexto_id',NULL,'estado','desactivado'); END IF;
  IF NOT metricas_privadas.permitida(a,p_publicacion_id) OR NOT EXISTS(
    SELECT 1 FROM public.chats ch JOIN public.products_services p ON p.id=p_publicacion_id
    WHERE ch.id=p_chat_id AND a IN(ch.comprador_id,ch.vendedor_id)
      AND p.creador_id IN(ch.comprador_id,ch.vendedor_id)) THEN
    RAISE EXCEPTION 'Consulta no disponible' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('metricas:contexto:'||a::text||p_chat_id::text||p_publicacion_id::text,0));
  SELECT * INTO c FROM metricas_privadas.contextos WHERE comprador=a AND chat_id=p_chat_id
    AND publicacion_id=p_publicacion_id AND vence_en>now() ORDER BY creada_en DESC LIMIT 1;
  IF c.id IS NULL THEN
    IF (SELECT count(*) FROM metricas_privadas.contextos WHERE comprador=a AND creada_en>now()-interval '1 day')>=100 THEN
      RETURN jsonb_build_object('contexto_id',NULL,'estado','desactivado'); END IF;
    INSERT INTO metricas_privadas.contextos(comprador,vendedor,publicacion_id,chat_id)
      SELECT a,p.creador_id,p.id,p_chat_id FROM public.products_services p WHERE p.id=p_publicacion_id RETURNING * INTO c;
  END IF;
  RETURN jsonb_build_object('contexto_id',c.id,'estado','listo');
END $$;

CREATE FUNCTION metricas_privadas.celda(p_valor numeric,p_estado text DEFAULT 'completo') RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT CASE WHEN p_estado='completo' THEN jsonb_build_object('estado',p_estado,'valor',coalesce(p_valor,0))
    ELSE jsonb_build_object('estado',p_estado) END;
$$;
CREATE FUNCTION metricas_privadas.periodo(p_inicio timestamptz,p_fin timestamptz,p_dias integer) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT jsonb_build_object('dias',p_dias,'inicio',p_inicio,'fin',p_fin,'zona','America/Mexico_City');
$$;
CREATE FUNCTION metricas_privadas.tasa(p_numerador numeric,p_denominador numeric,p_estado text) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT CASE WHEN p_estado<>'completo' THEN jsonb_build_object('estado',p_estado)
   WHEN coalesce(p_denominador,0)=0 THEN jsonb_build_object('estado','sin_medicion')
   ELSE jsonb_build_object('estado','completo','valor',p_numerador/p_denominador,
     'numerador',p_numerador,'denominador',p_denominador) END;
$$;

CREATE FUNCTION metricas_privadas.cobertura_completa(p_metrica text,p_inicio date,p_fin date) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT count(*)=p_fin-p_inicio FROM metricas_privadas.cobertura
    WHERE metrica=p_metrica AND plataforma='todas' AND completa AND dia>=p_inicio AND dia<p_fin;
$$;

CREATE FUNCTION metricas_privadas.exposiciones(p_vendedor uuid,p_inicio timestamptz,p_fin timestamptz,p_publicacion uuid DEFAULT NULL)
RETURNS TABLE(actor uuid,publicacion_id uuid,vinculada boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT s.actor,s.publicacion_id,EXISTS(SELECT 1 FROM metricas_privadas.senales o
    WHERE o.exposicion_id=s.id AND o.evento='listing_open' AND o.actor=s.actor AND o.publicacion_id=s.publicacion_id
      AND o.sesion_id IS NOT DISTINCT FROM s.sesion_id
      AND o.recibida_en>=s.recibida_en AND o.recibida_en<s.recibida_en+interval '168 hours')
  FROM metricas_privadas.senales s WHERE s.evento='explore_impression' AND s.superficie IN('inicio','buscar','categoria')
    AND s.recibida_en>=p_inicio AND s.recibida_en<p_fin AND (p_vendedor IS NULL OR s.vendedor_id=p_vendedor)
    AND (p_publicacion IS NULL OR s.publicacion_id=p_publicacion)
    AND metricas_privadas.externa(s.actor) AND metricas_privadas.externa(s.vendedor_id);
$$;

-- All disclosed behavioral cells share one closed non-overlapping weekly block.
-- The signature partition includes every publication and funnel stage shown by
-- the endpoint. If a group has 1..4 accounts, suppress the entire projection,
-- including totals and complements. No p_publicacion/date/platform filters.
CREATE FUNCTION metricas_privadas.privacidad(p_vendedor uuid,p_inicio timestamptz,p_fin timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  WITH memberships AS (
    SELECT s.actor,s.publicacion_id::text||':apertura' AS celda
      FROM metricas_privadas.senales s WHERE (p_vendedor IS NULL OR s.vendedor_id=p_vendedor)
      AND s.evento='listing_open' AND s.recibida_en>=p_inicio AND s.recibida_en<p_fin
      AND metricas_privadas.externa(s.actor) AND metricas_privadas.externa(s.vendedor_id)
    UNION
    SELECT x.actor,x.publicacion_id::text||':ctr:'||x.vinculada::text
      FROM metricas_privadas.exposiciones(p_vendedor,p_inicio,p_fin) x
    UNION
    SELECT s.buyer_id,s.product_id::text||':venta_operativa'
      FROM public.sale_confirmations s WHERE p_vendedor IS NULL AND s.status='completed' AND s.buyer_confirmed AND s.seller_confirmed
      AND s.completed_at>=p_inicio AND s.completed_at<p_fin AND metricas_privadas.externa(s.buyer_id) AND metricas_privadas.externa(s.seller_id)
    UNION
    SELECT h.actor,h.publicacion_id::text||':'||h.tipo FROM metricas_privadas.hechos h
      WHERE h.tipo<>'venta' AND (p_vendedor IS NULL OR h.vendedor_id=p_vendedor)
      AND h.ocurrio_en>=p_inicio AND h.ocurrio_en<p_fin AND metricas_privadas.externa(h.actor) AND metricas_privadas.externa(h.vendedor_id)
    UNION
    SELECT e.actor,e.publicacion_id::text||':funnel:'||e.origen||':'||stage.name
      FROM metricas_privadas.episodios e
      CROSS JOIN LATERAL (VALUES ('impresion',true),('apertura',e.apertura_en IS NOT NULL),
        ('contacto',e.contacto_en IS NOT NULL),('respuesta',e.respuesta_en IS NOT NULL),('venta',e.venta_en IS NOT NULL)) stage(name,achieved)
      WHERE e.inicio>=p_inicio AND e.inicio<p_fin AND e.fin<=now()
      AND (p_vendedor IS NULL OR e.vendedor_id=p_vendedor) AND stage.achieved
      AND metricas_privadas.externa(e.actor) AND metricas_privadas.externa(e.vendedor_id)
  ), signatures AS (SELECT actor,array_agg(celda ORDER BY celda) AS signature FROM memberships GROUP BY actor),
  buckets AS(SELECT count(*) AS n FROM signatures GROUP BY signature)
  SELECT coalesce(min(n)>=5,true) FROM buckets;
$$;

CREATE FUNCTION metricas_privadas.extras(p_vendedor uuid,p_publicacion uuid,p_inicio timestamptz,p_fin timestamptz,p_estado text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE impressions bigint; linked bigint; opens bigint; contacts bigint; BEGIN
  IF p_estado<>'completo' THEN RETURN jsonb_build_object('impresiones',metricas_privadas.celda(NULL,p_estado),
    'ctr_explorar',metricas_privadas.tasa(NULL,NULL,p_estado),'conversion_ficha_contacto',metricas_privadas.tasa(NULL,NULL,p_estado)); END IF;
  SELECT count(*),count(*) FILTER(WHERE x.vinculada) INTO impressions,linked
    FROM metricas_privadas.exposiciones(p_vendedor,p_inicio,p_fin,p_publicacion) x;
  SELECT count(DISTINCT(e.actor,e.publicacion_id)),count(DISTINCT(e.actor,e.publicacion_id)) FILTER(WHERE e.contacto_en IS NOT NULL)
    INTO opens,contacts FROM metricas_privadas.episodios e WHERE e.origen='ficha' AND e.inicio>=p_inicio AND e.inicio<p_fin
      AND e.fin<=now() AND (p_vendedor IS NULL OR e.vendedor_id=p_vendedor) AND (p_publicacion IS NULL OR e.publicacion_id=p_publicacion)
      AND metricas_privadas.externa(e.actor) AND metricas_privadas.externa(e.vendedor_id);
  RETURN jsonb_build_object('impresiones',metricas_privadas.celda(impressions),
    'ctr_explorar',metricas_privadas.tasa(linked,impressions,p_estado),
    'conversion_ficha_contacto',metricas_privadas.tasa(contacts,opens,p_estado));
END $$;

CREATE FUNCTION metricas_privadas.construir(p_vendedor uuid,p_dias integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d date:=(now() AT TIME ZONE 'America/Mexico_City')::date;
  v_inicio timestamptz; v_fin timestamptz; v_op_inicio timestamptz; v_op_fin timestamptz; cfg metricas_privadas.configuracion;
  dia_inicio date; dia_fin date; dia_maduro date; estado text; vacia jsonb; resumen jsonb; filas jsonb; funnel jsonb; n integer;
  en_piloto boolean; panel_activo boolean;
BEGIN
  IF p_dias IS NULL OR p_dias NOT IN(7,30) THEN RAISE EXCEPTION 'Periodo inválido' USING ERRCODE='22023'; END IF;
  SELECT * INTO cfg FROM metricas_privadas.configuracion WHERE id;
  en_piloto:=p_vendedor IS NULL OR EXISTS(SELECT 1 FROM metricas_privadas.piloto_vendedores WHERE vendedor_id=p_vendedor);
  panel_activo:=cfg.panel IS TRUE AND en_piloto;
  dia_inicio:=date_trunc('week',d::timestamp)::date-14;
  dia_fin:=dia_inicio+7;
  v_inicio:=dia_inicio::timestamp AT TIME ZONE 'America/Mexico_City';
  v_fin:=dia_fin::timestamp AT TIME ZONE 'America/Mexico_City';
  dia_maduro:=((v_fin+interval '168 hours'-interval '1 microsecond') AT TIME ZONE 'America/Mexico_City')::date+1;
  v_op_fin:=(d+1)::timestamp AT TIME ZONE 'America/Mexico_City';
  v_op_inicio:=(d+1-p_dias)::timestamp AT TIME ZONE 'America/Mexico_City';
  IF p_vendedor IS NULL THEN v_op_inicio:=v_inicio; v_op_fin:=v_fin; END IF;
  estado:=CASE WHEN NOT panel_activo OR cfg.inicio>v_inicio THEN 'sin_medicion'
    WHEN v_fin+interval '168 hours'>now()
      OR NOT metricas_privadas.cobertura_completa('visual',dia_inicio,dia_maduro)
      OR NOT metricas_privadas.cobertura_completa('dominio',dia_inicio,dia_maduro)
      OR EXISTS(SELECT 1 FROM metricas_privadas.salud WHERE fallos>0 AND dia>=dia_inicio AND dia<dia_maduro)
    THEN 'parcial' ELSE 'completo' END;
  IF estado='completo' AND NOT metricas_privadas.privacidad(p_vendedor,v_inicio,v_fin) THEN estado:='muestra_insuficiente'; END IF;
  vacia:=jsonb_build_object('aperturas',metricas_privadas.celda(NULL,estado),'visitantes',metricas_privadas.celda(NULL,estado),
    'contactos',metricas_privadas.celda(NULL,estado),'respuestas',metricas_privadas.celda(NULL,estado),
    'ventas',metricas_privadas.celda(NULL,estado),'unidades',metricas_privadas.celda(NULL,estado),
    'favoritos_nuevos',metricas_privadas.celda(NULL,estado));
  vacia:=vacia||metricas_privadas.extras(p_vendedor,NULL,v_inicio,v_fin,estado);
  resumen:=vacia; filas:='[]'::jsonb;
  funnel:=jsonb_build_object('estado',estado,'unidad','pareja_cuenta_publicacion','ventana_horas',168,
    'periodo',metricas_privadas.periodo(v_inicio,v_fin,7),'etapas',jsonb_build_object(
    'impresiones',metricas_privadas.celda(NULL,estado),'aperturas',metricas_privadas.celda(NULL,estado),
    'contactos',metricas_privadas.celda(NULL,estado),'respuestas',metricas_privadas.celda(NULL,estado),'ventas',metricas_privadas.celda(NULL,estado)));
  IF panel_activo THEN
    -- Operational facts stay in the domain and use the requested 7/30 day dates.
    SELECT jsonb_build_object('ventas',metricas_privadas.celda(count(*)),
      'unidades',metricas_privadas.celda(coalesce(sum(s.cantidad),0))) INTO resumen
      FROM public.sale_confirmations s WHERE s.status='completed' AND s.buyer_confirmed AND s.seller_confirmed
      AND s.completed_at>=v_op_inicio AND s.completed_at<v_op_fin AND (p_vendedor IS NULL OR s.seller_id=p_vendedor)
      AND metricas_privadas.externa(s.buyer_id) AND metricas_privadas.externa(s.seller_id);
    -- Seller may inspect already-authorized own operations. Admin is aggregate only
    -- and applies the same suppression to these cells as the behavioral projection.
    IF p_vendedor IS NULL AND estado<>'completo' THEN resumen:=vacia;
    ELSE resumen:=vacia||resumen; END IF;
    IF estado='completo' THEN
      SELECT resumen||jsonb_build_object(
        'aperturas',metricas_privadas.celda(count(*) FILTER(WHERE evento='listing_open')),
        'visitantes',metricas_privadas.celda(count(DISTINCT actor) FILTER(WHERE evento='listing_open'))) INTO resumen
      FROM metricas_privadas.senales WHERE recibida_en>=v_inicio AND recibida_en<v_fin
        AND (p_vendedor IS NULL OR vendedor_id=p_vendedor) AND metricas_privadas.externa(actor) AND metricas_privadas.externa(vendedor_id);
      SELECT resumen||jsonb_build_object(
        'contactos',metricas_privadas.celda(count(DISTINCT (actor,publicacion_id)) FILTER(WHERE tipo='contacto')),
        'respuestas',metricas_privadas.celda(count(DISTINCT (actor,publicacion_id)) FILTER(WHERE tipo='respuesta')),
        'favoritos_nuevos',metricas_privadas.celda(count(DISTINCT (actor,publicacion_id)) FILTER(WHERE tipo='favorito'))) INTO resumen
      FROM metricas_privadas.hechos WHERE ocurrio_en>=v_inicio AND ocurrio_en<v_fin AND (p_vendedor IS NULL OR vendedor_id=p_vendedor)
        AND metricas_privadas.externa(actor) AND metricas_privadas.externa(vendedor_id);
      SELECT jsonb_build_object('estado',estado,'unidad','pareja_cuenta_publicacion','ventana_horas',168,
        'periodo',metricas_privadas.periodo(v_inicio,v_fin,7),'etapas',jsonb_build_object(
        'impresiones',metricas_privadas.celda(count(DISTINCT(actor,publicacion_id))),
        'aperturas',metricas_privadas.celda(count(DISTINCT(actor,publicacion_id)) FILTER(WHERE apertura_en IS NOT NULL)),
        'contactos',metricas_privadas.celda(count(DISTINCT(actor,publicacion_id)) FILTER(WHERE contacto_en IS NOT NULL)),
        'respuestas',metricas_privadas.celda(count(DISTINCT(actor,publicacion_id)) FILTER(WHERE respuesta_en IS NOT NULL)),
        'ventas',metricas_privadas.celda(count(DISTINCT(actor,publicacion_id)) FILTER(WHERE venta_en IS NOT NULL)))) INTO funnel
      FROM metricas_privadas.episodios e WHERE e.origen='explorar' AND e.inicio>=v_inicio AND e.inicio<v_fin AND e.fin<=now()
        AND (p_vendedor IS NULL OR vendedor_id=p_vendedor) AND metricas_privadas.externa(actor) AND metricas_privadas.externa(vendedor_id);
    END IF;
    resumen:=resumen||metricas_privadas.extras(p_vendedor,NULL,v_inicio,v_fin,estado);
    SELECT count(*) INTO n FROM public.products_services WHERE (p_vendedor IS NULL OR creador_id=p_vendedor);
    IF n<=500 THEN
      WITH publications AS (SELECT p.id,p.titulo,CASE WHEN p.tipo::text='servicio' THEN 'servicio' ELSE 'producto' END tipo
        FROM public.products_services p WHERE (p_vendedor IS NULL OR p.creador_id=p_vendedor)),
      sales AS(SELECT s.product_id,count(*) ventas,sum(s.cantidad) unidades FROM public.sale_confirmations s
        WHERE s.status='completed' AND s.buyer_confirmed AND s.seller_confirmed AND s.completed_at>=v_op_inicio AND s.completed_at<v_op_fin
          AND (p_vendedor IS NULL OR s.seller_id=p_vendedor) AND metricas_privadas.externa(s.buyer_id) AND metricas_privadas.externa(s.seller_id) GROUP BY s.product_id),
      signals AS(SELECT publicacion_id,count(*) FILTER(WHERE evento='listing_open') aperturas,
          count(DISTINCT actor) FILTER(WHERE evento='listing_open') visitantes FROM metricas_privadas.senales
        WHERE recibida_en>=v_inicio AND recibida_en<v_fin AND (p_vendedor IS NULL OR vendedor_id=p_vendedor)
          AND metricas_privadas.externa(actor) AND metricas_privadas.externa(vendedor_id) GROUP BY publicacion_id),
      facts AS(SELECT publicacion_id,count(DISTINCT actor) FILTER(WHERE tipo='contacto') contactos,
          count(DISTINCT actor) FILTER(WHERE tipo='respuesta') respuestas,count(DISTINCT actor) FILTER(WHERE tipo='favorito') favoritos
        FROM metricas_privadas.hechos WHERE ocurrio_en>=v_inicio AND ocurrio_en<v_fin AND (p_vendedor IS NULL OR vendedor_id=p_vendedor)
          AND metricas_privadas.externa(actor) AND metricas_privadas.externa(vendedor_id) GROUP BY publicacion_id)
      SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'titulo',left(p.titulo,300),'tipo',p.tipo,
        'ventas',metricas_privadas.celda(coalesce(sa.ventas,0),CASE WHEN p_vendedor IS NULL THEN estado ELSE 'completo' END),
        'unidades',metricas_privadas.celda(coalesce(sa.unidades,0),CASE WHEN p_vendedor IS NULL THEN estado ELSE 'completo' END),
        'aperturas',metricas_privadas.celda(coalesce(si.aperturas,0),estado),'visitantes',metricas_privadas.celda(coalesce(si.visitantes,0),estado),
        'contactos',metricas_privadas.celda(coalesce(f.contactos,0),estado),'respuestas',metricas_privadas.celda(coalesce(f.respuestas,0),estado),
        'favoritos_nuevos',metricas_privadas.celda(coalesce(f.favoritos,0),estado))
        ||metricas_privadas.extras(p_vendedor,p.id,v_inicio,v_fin,estado) ORDER BY p.id),'[]'::jsonb) INTO filas
      FROM publications p LEFT JOIN sales sa ON sa.product_id=p.id LEFT JOIN signals si ON si.publicacion_id=p.id LEFT JOIN facts f ON f.publicacion_id=p.id;
    ELSE estado:='parcial'; filas:='[]'::jsonb; END IF;
  END IF;
  RETURN jsonb_build_object('version',1,'estado',estado,'corte',now(),'inicio_cobertura',cfg.inicio,
    'periodo',metricas_privadas.periodo(v_inicio,v_fin,7),'periodo_operativo',metricas_privadas.periodo(v_op_inicio,v_op_fin,CASE WHEN p_vendedor IS NULL THEN 7 ELSE p_dias END),
    'captura_habilitada',cfg.captura IS TRUE AND en_piloto,'panel_habilitado',panel_activo,'resumen',resumen,'publicaciones',filas,'embudo',funnel);
END $$;

CREATE FUNCTION public.obtener_metricas_vendedor(p_dias integer DEFAULT 30) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); BEGIN
  IF a IS NULL OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=a AND es_vendedor AND NOT is_hidden) THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('metricas:publicacion:'||a::text,0));
  RETURN metricas_privadas.congelar(a,metricas_privadas.construir(a,p_dias));
END $$;

CREATE FUNCTION public.obtener_metricas_admin(p_dias integer DEFAULT 30) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); r jsonb; ini timestamptz; fin timestamptz; dia_inicio date; dia_fin date;
  cohorts jsonb; origins jsonb; census_state text; origin_state text; d7_state text; active_state text;
  visit_state text; role_state text; joint_safe boolean; v_activos bigint; v_visitas bigint; v_rol bigint; v_poblacion bigint;
  altas_publicadas bigint; visitantes_publicados bigint; BEGIN
  IF a IS NULL OR coalesce(auth.jwt()->>'aal','')<>'aal2' OR NOT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=a AND role='admin')
     OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=a AND NOT is_hidden) THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('metricas:publicacion:admin',0));
  r:=metricas_privadas.construir(NULL,p_dias); ini:=(r->'periodo'->>'inicio')::timestamptz; fin:=(r->'periodo'->>'fin')::timestamptz;
  IF (r->>'panel_habilitado')::boolean IS TRUE THEN
    INSERT INTO metricas_privadas.auditoria(actor,accion) VALUES(a,'lectura_panel_admin');
  END IF;
  dia_inicio:=(ini AT TIME ZONE 'America/Mexico_City')::date;
  dia_fin:=(fin AT TIME ZONE 'America/Mexico_City')::date;
  census_state:=CASE WHEN (r->>'panel_habilitado')::boolean IS DISTINCT FROM TRUE OR (r->>'inicio_cobertura')::timestamptz>ini
    THEN 'sin_medicion' ELSE 'completo' END;
  -- Canonical signup universe: verified auth account AND valid profile, same
  -- external exclusions as acquisition. No callback event creates an account.
  WITH days AS(SELECT day.dia, census_state='completo'
      AND metricas_privadas.cobertura_completa('visita',day.dia+7,day.dia+8)
      AND metricas_privadas.cobertura_completa('alta',day.dia,day.dia+1)
      AND ((day.dia+8)::timestamp AT TIME ZONE 'America/Mexico_City')<=now() AS covered
    FROM generate_series(0,6) offset_day CROSS JOIN LATERAL (SELECT dia_inicio+offset_day AS dia) day),
  eligible AS(SELECT u.id,d.dia,d.covered,coalesce(o.canal,'desconocido') canal,coalesce(o.medio,'desconocido') medio,
      EXISTS(SELECT 1 FROM public.actividad_diaria ad WHERE ad.user_id=u.id AND ad.dia=d.dia+7) retained
    FROM auth.users u JOIN days d ON (u.created_at AT TIME ZONE 'America/Mexico_City')::date=d.dia
    LEFT JOIN metricas_privadas.origen_altas o ON o.usuario_id=u.id
    WHERE u.created_at>=ini AND u.created_at<fin AND metricas_privadas.externa(u.id)),
  joint AS(SELECT NOT EXISTS(SELECT 1 FROM eligible GROUP BY CASE WHEN covered THEN dia END,canal,medio,
      CASE WHEN covered THEN retained END HAVING count(*)<5) safe),
  counts AS(SELECT d.dia,d.covered,count(e.id) total,count(e.id) FILTER(WHERE e.retained) retained
    FROM days d LEFT JOIN eligible e ON e.dia=d.dia GROUP BY d.dia,d.covered),
  states AS(SELECT *,CASE WHEN NOT covered OR total=0 THEN 'sin_medicion'
      WHEN total<5 OR retained BETWEEN 1 AND 4 OR total-retained BETWEEN 1 AND 4 THEN 'muestra_insuficiente' ELSE 'completo' END s FROM counts)
  SELECT (SELECT safe FROM joint),
    CASE WHEN bool_or(s='completo') THEN 'completo' WHEN bool_or(s='muestra_insuficiente') THEN 'muestra_insuficiente' ELSE 'sin_medicion' END,
    jsonb_agg(CASE WHEN s='completo' THEN jsonb_build_object('dia',dia,'estado',s,'numerador',retained,'denominador',total,'tasa',retained::numeric/total)
      ELSE jsonb_build_object('dia',dia,'estado',s) END ORDER BY dia)
    INTO joint_safe,d7_state,cohorts FROM states;
  -- Keep D7 available if marginal counts are safe. Suppress the acquisition
  -- breakdown when publishing it alongside D7 would expose a small intersection.
  origin_state:=CASE WHEN census_state<>'completo' OR NOT metricas_privadas.cobertura_completa('alta',dia_inicio,dia_fin) THEN 'sin_medicion'
    WHEN NOT joint_safe THEN 'muestra_insuficiente' ELSE 'completo' END;
  origins:='[]'::jsonb;
  IF origin_state='completo' THEN
    WITH labels AS(SELECT coalesce(o.canal,'desconocido') canal,coalesce(o.medio,'desconocido') medio,count(*) n
      FROM auth.users u LEFT JOIN metricas_privadas.origen_altas o ON o.usuario_id=u.id
      WHERE u.created_at>=ini AND u.created_at<fin AND metricas_privadas.externa(u.id) GROUP BY 1,2)
    SELECT coalesce(jsonb_agg(jsonb_build_object('canal',canal,'medio',medio,'estado','completo','valor',n) ORDER BY canal,medio),'[]'),
      coalesce(sum(n),0) INTO origins,altas_publicadas FROM labels;
  END IF;
  -- Reuse the governed action catalog. Do not redefine active as last_seen or role.
  SELECT m.usuarios_activos,m.usuarios_con_visita INTO v_activos,v_visitas
    FROM public.metricas_semanales_externas(4) m WHERE m.semana=dia_inicio;
  -- The governed SQL defines external activity and visits by the account
  -- exclusion table. Use that same universe for their complement checks.
  SELECT count(*) INTO v_poblacion FROM public.profiles p
    WHERE NOT EXISTS(SELECT 1 FROM public.cuentas_internas c WHERE c.user_id=p.id);
  active_state:=CASE WHEN census_state<>'completo' OR v_activos IS NULL
      OR NOT metricas_privadas.cobertura_completa('dominio',dia_inicio,dia_fin) THEN 'sin_medicion'
    WHEN v_activos BETWEEN 1 AND 4 OR v_poblacion-v_activos BETWEEN 1 AND 4 THEN 'muestra_insuficiente' ELSE 'completo' END;
  visit_state:=CASE WHEN census_state<>'completo' OR v_visitas IS NULL
      OR NOT metricas_privadas.cobertura_completa('visita',dia_inicio,dia_fin) THEN 'sin_medicion'
    WHEN v_visitas BETWEEN 1 AND 4 OR v_poblacion-v_visitas BETWEEN 1 AND 4 THEN 'muestra_insuficiente' ELSE 'completo' END;
  -- The governed RPC returns counts, without account memberships. Withhold
  -- nearby marginals where the dashboard could make subtraction meaningful.
  visitantes_publicados:=(r->'resumen'->'visitantes'->>'valor')::bigint;
  IF active_state='completo' AND visit_state='completo' AND abs(v_activos-v_visitas) BETWEEN 1 AND 4 THEN
    active_state:='muestra_insuficiente'; visit_state:='muestra_insuficiente';
  END IF;
  IF active_state='completo' AND (abs(v_activos-altas_publicadas) BETWEEN 1 AND 4
      OR abs(v_activos-visitantes_publicados) BETWEEN 1 AND 4) THEN active_state:='muestra_insuficiente'; END IF;
  IF visit_state='completo' AND (abs(v_visitas-altas_publicadas) BETWEEN 1 AND 4
      OR abs(v_visitas-visitantes_publicados) BETWEEN 1 AND 4) THEN visit_state:='muestra_insuficiente'; END IF;
  SELECT count(*),count(*) FILTER(WHERE p.es_vendedor) INTO v_poblacion,v_rol
    FROM public.profiles p WHERE metricas_privadas.externa(p.id);
  role_state:=CASE WHEN census_state<>'completo' THEN 'sin_medicion'
    WHEN v_rol BETWEEN 1 AND 4 OR v_poblacion-v_rol BETWEEN 1 AND 4
      OR EXISTS(SELECT 1 FROM metricas_privadas.publicaciones_cerradas WHERE ambito='admin' AND semana<>ini
        AND abs(rol_publicado-v_rol) BETWEEN 1 AND 4)
    THEN 'muestra_insuficiente' ELSE 'completo' END;
  r:=r||jsonb_build_object('retencion_d7',jsonb_build_object('estado',d7_state,'cohortes',cohorts),
    'origen_registros',jsonb_build_object('estado',origin_state,'canales',origins),
    'activos_por_accion',metricas_privadas.celda(v_activos,active_state),
    'visitas_autenticadas',metricas_privadas.celda(v_visitas,visit_state),
    'vendedores_con_rol',metricas_privadas.celda(v_rol,role_state));
  RETURN metricas_privadas.congelar(NULL,r);
END $$;

CREATE FUNCTION metricas_privadas.validar_contexto_mensaje() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE candidates integer; chosen uuid; BEGIN
  IF NOT metricas_privadas.captura_activa() THEN
    NEW.metricas_contexto_id:=NULL; NEW.metricas_respuesta_a:=NULL; RETURN NEW; END IF;
  IF NEW.metricas_respuesta_a IS NOT NULL THEN
    -- Explicit selection never falls back to another query if linkage is absent.
    SELECT c.id INTO chosen FROM public.messages m JOIN metricas_privadas.contextos c
      ON c.id=m.metricas_contexto_id OR c.primer_mensaje=m.id
      WHERE m.id=NEW.metricas_respuesta_a AND m.chat_id=NEW.chat_id AND m.autor_id=c.comprador
        AND NEW.autor_id=c.vendedor AND c.chat_id=NEW.chat_id AND c.contacto_en IS NOT NULL
        AND c.vence_en>now() AND NOT m.is_hidden AND m.message_type IN('user_text','purchase_intent')
      ORDER BY c.creada_en LIMIT 1;
    NEW.metricas_contexto_id:=chosen;
    -- An invalid foreign message id must not become a new information channel.
    NEW.metricas_respuesta_a:=NULL;
  ELSIF NEW.metricas_contexto_id IS NULL AND NEW.message_type='user_text' THEN
    SELECT count(*),min(c.id::text)::uuid INTO candidates,chosen FROM metricas_privadas.contextos c
      WHERE c.chat_id=NEW.chat_id AND c.vendedor=NEW.autor_id AND c.contacto_en IS NOT NULL
        AND c.vence_en>now();
    IF candidates=1 THEN NEW.metricas_contexto_id:=chosen; END IF;
  END IF;
  IF NEW.metricas_contexto_id IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM metricas_privadas.contextos c WHERE c.id=NEW.metricas_contexto_id AND c.chat_id=NEW.chat_id
    AND NEW.autor_id IN(c.comprador,c.vendedor) AND c.vence_en>now() AND NEW.message_type='user_text'
    AND (NEW.autor_id=c.comprador OR c.contacto_en IS NOT NULL)) THEN NEW.metricas_contexto_id:=NULL; END IF;
  RETURN NEW;
  EXCEPTION WHEN OTHERS THEN NEW.metricas_contexto_id:=NULL; NEW.metricas_respuesta_a:=NULL;
    PERFORM metricas_privadas.fallo('contexto'); RETURN NEW;
END $$;
CREATE TRIGGER metricas_validar_contexto BEFORE INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION metricas_privadas.validar_contexto_mensaje();

CREATE FUNCTION metricas_privadas.mensaje(p_mensaje uuid,p_contexto uuid DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE m public.messages; c metricas_privadas.contextos; v uuid; a uuid; inserted boolean:=false; BEGIN
  SELECT * INTO m FROM public.messages WHERE id=p_mensaje;
  IF NOT FOUND OR m.is_hidden OR m.message_type NOT IN ('user_text','purchase_intent')
    OR NOT metricas_privadas.captura_activa() THEN RETURN false; END IF;
  IF m.message_type='purchase_intent' THEN
    -- Only the domain RPC can write this message type; never infer an intention from text.
    IF m.publicacion_id IS NULL OR NOT metricas_privadas.permitida(m.autor_id,m.publicacion_id) THEN RETURN false; END IF;
    SELECT creador_id INTO v FROM public.products_services WHERE id=m.publicacion_id;
    IF NOT EXISTS(SELECT 1 FROM public.chats ch WHERE ch.id=m.chat_id AND m.autor_id IN(ch.comprador_id,ch.vendedor_id)
      AND v IN(ch.comprador_id,ch.vendedor_id)) THEN RETURN false; END IF;
    SELECT * INTO c FROM metricas_privadas.contextos WHERE primer_mensaje=m.id;
    IF c.id IS NULL THEN
      INSERT INTO metricas_privadas.contextos(comprador,vendedor,publicacion_id,chat_id,creada_en,vence_en,contacto_en,primer_mensaje)
        VALUES(m.autor_id,v,m.publicacion_id,m.chat_id,m.created_at,m.created_at+interval '168 hours',m.created_at,m.id)
        RETURNING * INTO c;
    END IF;
  ELSE
    SELECT * INTO c FROM metricas_privadas.contextos WHERE id=coalesce(p_contexto,m.metricas_contexto_id)
      AND chat_id=m.chat_id AND m.autor_id IN(comprador,vendedor) AND m.created_at>=creada_en AND m.created_at<vence_en FOR UPDATE;
    IF c.id IS NULL THEN RETURN false; END IF;
    IF NOT metricas_privadas.permitida(c.comprador,c.publicacion_id) THEN RETURN false; END IF;
  END IF;
  IF m.autor_id=c.comprador THEN
    IF c.contacto_en IS NULL THEN
      UPDATE metricas_privadas.contextos SET contacto_en=m.created_at,primer_mensaje=m.id WHERE id=c.id RETURNING * INTO c;
    END IF;
    INSERT INTO metricas_privadas.hechos(tipo,clave,actor,vendedor_id,publicacion_id,ocurrio_en,contexto_id)
      VALUES('contacto',c.id,c.comprador,c.vendedor,c.publicacion_id,c.contacto_en,c.id) ON CONFLICT DO NOTHING;
    UPDATE metricas_privadas.episodios SET contacto_en=coalesce(contacto_en,c.contacto_en)
      WHERE actor=c.comprador AND publicacion_id=c.publicacion_id AND apertura_en IS NOT NULL
      AND apertura_en<=c.contacto_en AND inicio<=c.contacto_en AND fin>c.contacto_en;
    inserted:=true;
  ELSIF m.autor_id=c.vendedor AND c.contacto_en IS NOT NULL AND m.created_at>c.contacto_en THEN
    UPDATE metricas_privadas.contextos SET respuesta_en=coalesce(respuesta_en,m.created_at) WHERE id=c.id RETURNING * INTO c;
    INSERT INTO metricas_privadas.hechos(tipo,clave,actor,vendedor_id,publicacion_id,ocurrio_en,contexto_id)
      VALUES('respuesta',c.id,c.comprador,c.vendedor,c.publicacion_id,c.respuesta_en,c.id) ON CONFLICT DO NOTHING;
    UPDATE metricas_privadas.episodios SET respuesta_en=coalesce(respuesta_en,c.respuesta_en)
      WHERE actor=c.comprador AND publicacion_id=c.publicacion_id AND contacto_en=c.contacto_en AND fin>c.respuesta_en;
    inserted:=true;
  END IF;
  RETURN inserted;
END $$;
CREATE FUNCTION metricas_privadas.mensaje_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN
  PERFORM metricas_privadas.mensaje(NEW.id); RETURN NEW;
  EXCEPTION WHEN OTHERS THEN PERFORM metricas_privadas.fallo('mensaje'); RETURN NEW;
END $$;
CREATE TRIGGER metricas_mensaje AFTER INSERT ON public.messages FOR EACH ROW EXECUTE FUNCTION metricas_privadas.mensaje_trigger();

CREATE FUNCTION metricas_privadas.favorito_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN
  IF metricas_privadas.captura_activa() AND metricas_privadas.permitida(NEW.usuario_id,NEW.producto_id) THEN
    INSERT INTO metricas_privadas.hechos(tipo,clave,actor,vendedor_id,publicacion_id,ocurrio_en)
      SELECT 'favorito',NEW.id,NEW.usuario_id,p.creador_id,p.id,now() FROM public.products_services p WHERE p.id=NEW.producto_id
      ON CONFLICT DO NOTHING;
  END IF; RETURN NEW;
  EXCEPTION WHEN OTHERS THEN PERFORM metricas_privadas.fallo('favorito'); RETURN NEW;
END $$;
CREATE TRIGGER metricas_favorito AFTER INSERT ON public.favorites FOR EACH ROW EXECUTE FUNCTION metricas_privadas.favorito_trigger();

CREATE FUNCTION metricas_privadas.venta_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c metricas_privadas.contextos; n integer; BEGIN
  IF TG_OP='UPDATE' AND OLD.status='completed' THEN RETURN NEW; END IF;
  IF NEW.status<>'completed' OR NEW.completed_at IS NULL OR NOT coalesce(NEW.buyer_confirmed,false)
     OR NOT coalesce(NEW.seller_confirmed,false) OR NOT metricas_privadas.captura_activa()
     OR NOT metricas_privadas.externa(NEW.buyer_id) OR NOT metricas_privadas.externa(NEW.seller_id)
     OR NOT EXISTS(SELECT 1 FROM metricas_privadas.piloto_vendedores WHERE vendedor_id=NEW.seller_id) THEN RETURN NEW; END IF;
  -- Never use chats.ultimo_producto_id. Explicit purchase linkage wins; otherwise
  -- only a single answered query for the same buyer/publication is attributable.
  IF NEW.purchase_intent_message_id IS NOT NULL THEN
    SELECT * INTO c FROM metricas_privadas.contextos WHERE primer_mensaje=NEW.purchase_intent_message_id
      AND comprador=NEW.buyer_id AND vendedor=NEW.seller_id AND publicacion_id=NEW.product_id AND chat_id=NEW.chat_id
      AND respuesta_en<=NEW.completed_at AND vence_en>NEW.completed_at;
  ELSE
    SELECT count(*) INTO n FROM metricas_privadas.contextos WHERE comprador=NEW.buyer_id AND vendedor=NEW.seller_id
      AND publicacion_id=NEW.product_id AND chat_id=NEW.chat_id AND respuesta_en IS NOT NULL
      AND respuesta_en<=NEW.completed_at AND vence_en>NEW.completed_at;
    IF n=1 THEN SELECT * INTO c FROM metricas_privadas.contextos WHERE comprador=NEW.buyer_id AND vendedor=NEW.seller_id
      AND publicacion_id=NEW.product_id AND chat_id=NEW.chat_id AND respuesta_en IS NOT NULL
      AND respuesta_en<=NEW.completed_at AND vence_en>NEW.completed_at; END IF;
  END IF;
  INSERT INTO metricas_privadas.hechos(tipo,clave,actor,vendedor_id,publicacion_id,ocurrio_en,contexto_id,cantidad,monto)
    VALUES('venta',NEW.id,NEW.buyer_id,NEW.seller_id,NEW.product_id,NEW.completed_at,c.id,NEW.cantidad,NEW.precio_acordado)
    ON CONFLICT DO NOTHING;
  IF c.id IS NOT NULL AND c.respuesta_en IS NOT NULL THEN
    UPDATE metricas_privadas.episodios SET venta_en=coalesce(venta_en,NEW.completed_at)
      WHERE actor=NEW.buyer_id AND publicacion_id=NEW.product_id AND respuesta_en=c.respuesta_en
      AND inicio<=NEW.completed_at AND fin>NEW.completed_at;
  END IF; RETURN NEW;
  EXCEPTION WHEN OTHERS THEN PERFORM metricas_privadas.fallo('venta'); RETURN NEW;
END $$;
-- The domain completion trigger derives status from either confirmation flag.
CREATE TRIGGER metricas_venta AFTER INSERT OR UPDATE OF status,buyer_confirmed,seller_confirmed ON public.sale_confirmations
  FOR EACH ROW EXECUTE FUNCTION metricas_privadas.venta_trigger();

CREATE FUNCTION public.preparar_origen_alta(p_codigo text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t metricas_privadas.tokens_origen; BEGIN
  IF NOT metricas_privadas.captura_activa() OR p_codigo IS NULL
    OR p_codigo !~ '^[A-Za-z0-9_-]{12,64}$' OR NOT EXISTS(SELECT 1 FROM metricas_privadas.campanas
      WHERE codigo=p_codigo AND activa AND desde<=now() AND hasta>now()) THEN
    RETURN jsonb_build_object('token',NULL,'vence_en',NULL); END IF;
  -- Global transaction lock makes the storage budget effective even when Next is bypassed.
  PERFORM pg_advisory_xact_lock(hashtextextended('metricas:origen:global',0));
  IF (SELECT count(*) FROM metricas_privadas.tokens_origen WHERE observada_en>now()-interval '1 hour')>=200
    OR (SELECT count(*) FROM metricas_privadas.tokens_origen)>=33600 THEN
    RETURN jsonb_build_object('token',NULL,'vence_en',NULL); END IF;
  INSERT INTO metricas_privadas.tokens_origen(codigo) VALUES(p_codigo) RETURNING * INTO t;
  RETURN jsonb_build_object('token',t.id,'vence_en',t.vence_en);
END $$;
CREATE FUNCTION public.registrar_origen_alta(p_token uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); t metricas_privadas.tokens_origen; creada timestamptz; BEGIN
  IF a IS NULL THEN RAISE EXCEPTION 'No autorizado' USING ERRCODE='42501'; END IF;
  IF NOT metricas_privadas.captura_activa() THEN RETURN jsonb_build_object('registrado',false,'estado','desactivado'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('metricas:alta:'||a::text,0));
  IF EXISTS(SELECT 1 FROM metricas_privadas.origen_altas WHERE usuario_id=a) THEN
    RETURN jsonb_build_object('registrado',true,'estado','repetido'); END IF;
  IF NOT EXISTS(SELECT 1 FROM auth.users u JOIN public.profiles p ON p.id=u.id WHERE u.id=a
    AND (u.email_confirmed_at IS NOT NULL OR u.phone_confirmed_at IS NOT NULL)) THEN
    RETURN jsonb_build_object('registrado',false,'estado','pendiente'); END IF;
  IF NOT metricas_privadas.externa(a) OR p_token IS NULL THEN RETURN jsonb_build_object('registrado',false,'estado','desconocido'); END IF;
  SELECT created_at INTO creada FROM auth.users WHERE id=a;
  SELECT * INTO t FROM metricas_privadas.tokens_origen WHERE id=p_token FOR UPDATE;
  IF NOT FOUND OR t.vence_en<=now() OR t.observada_en>creada OR t.observada_en<creada-interval '7 days'
    OR EXISTS(SELECT 1 FROM metricas_privadas.origen_altas WHERE token=p_token) THEN
    RETURN jsonb_build_object('registrado',false,'estado','desconocido'); END IF;
  INSERT INTO metricas_privadas.origen_altas(usuario_id,token,codigo,canal,medio)
    SELECT a,t.id,c.codigo,c.canal,c.medio FROM metricas_privadas.campanas c WHERE c.codigo=t.codigo;
  RETURN jsonb_build_object('registrado',true,'estado','registrado');
END $$;

CREATE FUNCTION metricas_privadas.purgar() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE cutoff timestamptz:=now()-interval '1080 hours'; BEGIN
  DELETE FROM metricas_privadas.origen_altas WHERE registrada_en<=cutoff;
  DELETE FROM metricas_privadas.tokens_origen WHERE vence_en<=now();
  DELETE FROM metricas_privadas.hechos WHERE ocurrio_en<=cutoff;
  DELETE FROM metricas_privadas.episodios WHERE inicio<=cutoff;
  DELETE FROM metricas_privadas.contextos WHERE creada_en<=cutoff;
  UPDATE public.messages m SET metricas_contexto_id=NULL,metricas_respuesta_a=NULL WHERE m.metricas_contexto_id IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM metricas_privadas.contextos c WHERE c.id=m.metricas_contexto_id);
  DELETE FROM metricas_privadas.senales WHERE recibida_en<=cutoff;
  -- Unlink sessions at the retention limit without deleting newer visual signals.
  DELETE FROM metricas_privadas.sesiones s WHERE creada_en<=cutoff
    OR (vence_en<=now() AND NOT EXISTS(SELECT 1 FROM metricas_privadas.senales se WHERE se.sesion_id=s.id));
  DELETE FROM metricas_privadas.cobertura WHERE dia<(now() AT TIME ZONE 'America/Mexico_City')::date-45;
  DELETE FROM metricas_privadas.salud WHERE dia<(now() AT TIME ZONE 'America/Mexico_City')::date-45;
  DELETE FROM metricas_privadas.auditoria WHERE fecha<=cutoff;
  DELETE FROM metricas_privadas.publicaciones_cerradas WHERE semana+interval '168 hours'<=cutoff;
  RETURN jsonb_build_object('purga_hasta',cutoff);
END $$;

CREATE FUNCTION public.iniciar_sesion_metricas(p_publicacion_id uuid,p_sesion_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); s metricas_privadas.sesiones; BEGIN
  IF NOT metricas_privadas.captura_activa() OR NOT metricas_privadas.permitida(a,p_publicacion_id) THEN
    RETURN jsonb_build_object('habilitada',false,'sesion_id',NULL,'vence_en',NULL); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('metricas:sesion:'||a::text,0));
  UPDATE metricas_privadas.sesiones SET vence_en=least(now()+interval '30 minutes',creada_en+interval '1080 hours')
    WHERE id=p_sesion_id AND actor=a AND vence_en>now() AND creada_en>now()-interval '1080 hours' RETURNING * INTO s;
  IF s.id IS NULL THEN
    IF (SELECT count(*) FROM metricas_privadas.sesiones WHERE actor=a AND creada_en>now()-interval '1 day')>=100 THEN
      RETURN jsonb_build_object('habilitada',false,'sesion_id',NULL,'vence_en',NULL); END IF;
    INSERT INTO metricas_privadas.sesiones(actor) VALUES(a) RETURNING * INTO s;
  END IF;
  RETURN jsonb_build_object('habilitada',true,'sesion_id',s.id,'vence_en',s.vence_en);
END $$;

CREATE FUNCTION public.registrar_evento_comportamiento(p_evento text,p_publicacion_id uuid,p_superficie text,
  p_evento_id uuid,p_sesion_id uuid,p_exposicion_id uuid DEFAULT NULL,p_version integer DEFAULT 1) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v uuid; e uuid; canon uuid; s metricas_privadas.senales; BEGIN
  IF p_evento NOT IN ('explore_impression','listing_open') OR p_evento IS NULL OR p_evento_id IS NULL
    OR p_publicacion_id IS NULL OR p_sesion_id IS NULL OR p_version IS DISTINCT FROM 1
    OR p_superficie IS NULL OR p_superficie NOT IN ('inicio','buscar','categoria','favoritos','vendedor','detalle','compartido')
    OR (p_evento='explore_impression' AND (p_superficie NOT IN ('inicio','buscar','categoria') OR p_exposicion_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'Señal inválida' USING ERRCODE='22023'; END IF;
  IF NOT metricas_privadas.captura_activa() THEN
    RETURN jsonb_build_object('capturado',false,'motivo','captura_desactivada','exposicion_id',NULL); END IF;
  IF a IS NULL THEN RETURN jsonb_build_object('capturado',false,'motivo','sin_sesion','exposicion_id',NULL); END IF;
  IF NOT metricas_privadas.permitida(a,p_publicacion_id) THEN
    RETURN jsonb_build_object('capturado',false,'motivo','excluido','exposicion_id',NULL); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('metricas:ingesta:'||a::text,0));
  IF NOT EXISTS(SELECT 1 FROM metricas_privadas.sesiones WHERE id=p_sesion_id AND actor=a AND vence_en>now()
      AND creada_en>now()-interval '1080 hours' FOR KEY SHARE) THEN
    RETURN jsonb_build_object('capturado',false,'motivo','excluido','exposicion_id',NULL); END IF;
  SELECT * INTO s FROM metricas_privadas.senales WHERE id=p_evento_id;
  IF FOUND THEN
    IF s.actor<>a OR s.publicacion_id<>p_publicacion_id OR s.evento<>p_evento OR s.sesion_id IS DISTINCT FROM p_sesion_id
      OR s.superficie<>p_superficie OR s.exposicion_id IS DISTINCT FROM p_exposicion_id THEN
      RETURN jsonb_build_object('capturado',false,'motivo','excluido','exposicion_id',NULL); END IF;
    RETURN jsonb_build_object('capturado',true,'motivo','repetido','exposicion_id',CASE WHEN s.evento='explore_impression' THEN s.id ELSE s.exposicion_id END);
  END IF;
  IF p_evento='explore_impression' THEN
    SELECT id INTO canon FROM metricas_privadas.senales WHERE actor=a AND publicacion_id=p_publicacion_id
      AND superficie=p_superficie AND sesion_id=p_sesion_id AND evento='explore_impression';
    IF FOUND THEN RETURN jsonb_build_object('capturado',true,'motivo','repetido','exposicion_id',canon); END IF;
  END IF;
  IF (SELECT count(*) FROM metricas_privadas.senales WHERE actor=a AND recibida_en>now()-interval '1 minute')>=60
     OR (SELECT count(*) FROM metricas_privadas.senales WHERE recibida_en>now()-interval '1 minute')>=10000 THEN
    RETURN jsonb_build_object('capturado',false,'motivo','excluido','exposicion_id',NULL); END IF;
  IF p_exposicion_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM metricas_privadas.senales
    WHERE id=p_exposicion_id AND actor=a AND publicacion_id=p_publicacion_id AND sesion_id=p_sesion_id AND evento='explore_impression') THEN
    RETURN jsonb_build_object('capturado',false,'motivo','excluido','exposicion_id',NULL); END IF;
  SELECT creador_id INTO v FROM public.products_services WHERE id=p_publicacion_id;
  INSERT INTO metricas_privadas.senales(id,actor,publicacion_id,vendedor_id,sesion_id,evento,superficie,exposicion_id)
    VALUES(p_evento_id,a,p_publicacion_id,v,p_sesion_id,p_evento,p_superficie,p_exposicion_id);
  UPDATE metricas_privadas.sesiones SET vence_en=least(now()+interval '30 minutes',creada_en+interval '1080 hours') WHERE id=p_sesion_id;
  e:=metricas_privadas.episodio(a,p_publicacion_id,CASE WHEN p_evento='explore_impression' THEN 'explorar' ELSE 'ficha' END,now());
  IF p_evento='listing_open' AND p_exposicion_id IS NOT NULL THEN
    UPDATE metricas_privadas.episodios SET apertura_en=coalesce(apertura_en,now())
      WHERE actor=a AND publicacion_id=p_publicacion_id AND origen='explorar' AND inicio<=now() AND fin>now()
      AND EXISTS(SELECT 1 FROM metricas_privadas.senales se WHERE se.id=p_exposicion_id AND se.recibida_en>=inicio);
  END IF;
  RETURN jsonb_build_object('capturado',true,'motivo','registrado','exposicion_id',CASE WHEN p_evento='explore_impression' THEN p_evento_id ELSE p_exposicion_id END);
END $$;

CREATE FUNCTION metricas_privadas.suprimir(p_json jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE r jsonb; k text; v jsonb; BEGIN
  IF jsonb_typeof(p_json)='object' THEN
    r:='{}'; FOR k,v IN SELECT * FROM jsonb_each(p_json) LOOP
      IF k NOT IN('valor','numerador','denominador','tasa') THEN
        r:=r||jsonb_build_object(k,CASE WHEN k='estado' THEN '"sin_medicion"'::jsonb ELSE metricas_privadas.suprimir(v) END);
      END IF;
    END LOOP; RETURN r;
  ELSIF jsonb_typeof(p_json)='array' THEN
    SELECT coalesce(jsonb_agg(metricas_privadas.suprimir(value)),'[]') INTO r FROM jsonb_array_elements(p_json); RETURN r;
  END IF;
  RETURN p_json;
END $$;
CREATE FUNCTION metricas_privadas.congelar(p_vendedor uuid,p_informe jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE scope text:=coalesce(p_vendedor::text,'admin'); week_start timestamptz:=(p_informe->'periodo'->>'inicio')::timestamptz;
  snapshot metricas_privadas.publicaciones_cerradas; r jsonb; listings jsonb; BEGIN
  IF (p_informe->>'panel_habilitado')::boolean IS DISTINCT FROM TRUE THEN RETURN p_informe; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('metricas:publicacion:'||scope,0));
  SELECT * INTO snapshot FROM metricas_privadas.publicaciones_cerradas WHERE ambito=scope AND semana=week_start;
  IF NOT FOUND THEN
    IF p_informe->>'estado' IN('sin_medicion','parcial','error') AND (p_vendedor IS NOT NULL
      OR week_start<(p_informe->>'inicio_cobertura')::timestamptz) THEN RETURN p_informe; END IF;
    INSERT INTO metricas_privadas.publicaciones_cerradas(ambito,semana,contenido,rol_publicado)
      VALUES(scope,week_start,p_informe,(p_informe->'vendedores_con_rol'->>'valor')::bigint)
      RETURNING * INTO snapshot;
  END IF;
  IF snapshot.revocada THEN
    r:=metricas_privadas.suprimir(p_informe);
    IF p_vendedor IS NULL THEN r:=jsonb_set(r,'{origen_registros,canales}','[]'); END IF;
    RETURN r;
  END IF;
  r:=snapshot.contenido;
  r:=jsonb_set(r,'{captura_habilitada}',p_informe->'captura_habilitada');
  -- Only already-authorized own operational totals remain live. Behavioral
  -- counts/ratios and admin remain byte-stable through refreshes and 7/30 tabs.
  IF p_vendedor IS NOT NULL THEN
    r:=jsonb_set(r,'{periodo_operativo}',p_informe->'periodo_operativo');
    r:=jsonb_set(r,'{resumen}',r->'resumen'||jsonb_build_object('ventas',p_informe->'resumen'->'ventas','unidades',p_informe->'resumen'->'unidades'));
    SELECT coalesce(jsonb_agg(c.value||jsonb_build_object('ventas',f.value->'ventas','unidades',f.value->'unidades') ORDER BY c.value->>'id'),'[]') INTO listings
      FROM jsonb_array_elements(r->'publicaciones') c JOIN jsonb_array_elements(p_informe->'publicaciones') f ON c.value->>'id'=f.value->>'id';
    r:=jsonb_set(r,'{publicaciones}',listings);
  END IF;
  RETURN r;
END $$;
CREATE FUNCTION metricas_privadas.revocar_publicaciones() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN
  -- Erasure/exclusion invalidates frozen projections; it never publishes a
  -- neighboring count from which one erased account could be reconstructed.
  IF TG_TABLE_NAME='users' THEN DELETE FROM metricas_privadas.publicaciones_cerradas WHERE ambito=OLD.id::text; END IF;
  UPDATE metricas_privadas.publicaciones_cerradas SET revocada=true,contenido=NULL;
  RETURN OLD;
  EXCEPTION WHEN OTHERS THEN PERFORM metricas_privadas.fallo('revocacion');
    UPDATE metricas_privadas.configuracion SET panel=false; RETURN OLD;
END $$;
CREATE TRIGGER metricas_baja_cuenta BEFORE DELETE ON auth.users FOR EACH ROW EXECUTE FUNCTION metricas_privadas.revocar_publicaciones();
CREATE TRIGGER metricas_baja_publicacion BEFORE DELETE ON public.products_services FOR EACH ROW EXECUTE FUNCTION metricas_privadas.revocar_publicaciones();
CREATE TRIGGER metricas_exclusion AFTER INSERT OR UPDATE OR DELETE ON public.cuentas_internas FOR EACH ROW EXECUTE FUNCTION metricas_privadas.revocar_publicaciones();

CREATE FUNCTION metricas_privadas.revocar_vendedor_piloto() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN
  IF TG_OP='UPDATE' AND NEW.vendedor_id=OLD.vendedor_id THEN RETURN OLD; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('metricas:publicacion:'||OLD.vendedor_id::text,0));
  UPDATE metricas_privadas.publicaciones_cerradas SET revocada=true,contenido=NULL WHERE ambito=OLD.vendedor_id::text;
  RETURN OLD;
END $$;
CREATE TRIGGER metricas_revocar_vendedor_piloto AFTER DELETE OR UPDATE OF vendedor_id ON metricas_privadas.piloto_vendedores
  FOR EACH ROW EXECUTE FUNCTION metricas_privadas.revocar_vendedor_piloto();

CREATE FUNCTION metricas_privadas.revocar_cobertura() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN
  IF OLD.completa AND OLD.plataforma='todas' AND (TG_OP='DELETE' OR NOT NEW.completa) THEN
    UPDATE metricas_privadas.publicaciones_cerradas SET revocada=true,contenido=NULL
      WHERE OLD.dia >= (semana AT TIME ZONE 'America/Mexico_City')::date
        AND OLD.dia < ((semana+interval '336 hours'-interval '1 microsecond') AT TIME ZONE 'America/Mexico_City')::date+1;
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER metricas_revocar_cobertura AFTER UPDATE OF completa OR DELETE ON metricas_privadas.cobertura
  FOR EACH ROW EXECUTE FUNCTION metricas_privadas.revocar_cobertura();

-- Every private function is non-callable by API roles, including trigger helpers.
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA metricas_privadas FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA metricas_privadas TO service_role;
REVOKE ALL ON FUNCTION public.iniciar_sesion_metricas(uuid,uuid),
  public.registrar_evento_comportamiento(text,uuid,text,uuid,uuid,uuid,integer),
  public.crear_contexto_consulta_metricas(uuid,uuid),
  public.preparar_origen_alta(text),public.registrar_origen_alta(uuid),
  public.obtener_metricas_vendedor(integer),public.obtener_metricas_admin(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.iniciar_sesion_metricas(uuid,uuid),
  public.registrar_evento_comportamiento(text,uuid,text,uuid,uuid,uuid,integer),
  public.crear_contexto_consulta_metricas(uuid,uuid),
  public.registrar_origen_alta(uuid),public.obtener_metricas_vendedor(integer),public.obtener_metricas_admin(integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.preparar_origen_alta(text) TO anon,authenticated;

-- Deployments without pg_cron must provision an equivalent scheduled purge.
-- The job stays active while capture and panels are disabled.
DO $cron$
BEGIN
  IF EXISTS(SELECT 1 FROM pg_extension WHERE extname='pg_cron') THEN
    IF EXISTS(SELECT 1 FROM cron.job WHERE jobname='vicino-purgar-metricas-comportamiento') THEN
      PERFORM cron.unschedule('vicino-purgar-metricas-comportamiento');
    END IF;
    PERFORM cron.schedule('vicino-purgar-metricas-comportamiento','23 * * * *','SELECT metricas_privadas.purgar()');
  END IF;
END $cron$;
