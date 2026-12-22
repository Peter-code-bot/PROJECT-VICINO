-- Las métricas de comportamiento solo miden, y solo enseñan, lo del piloto.
--
-- Trae lo que se nota al encenderlas del commit 0377ae5f de Alejandro («Refuerza los controles del piloto
-- de métricas»), que staging corre desde el 6-dic y a master no llegó: abrir la sesión solo si se puede
-- medir, el panel de quien pregunta y vaciar al salir. Lo demás es nuevo.
--
--   iniciar_sesion_metricas  recibe la publicación y solo abre la sesión si se puede medir. Antes abría
--                            una, con la cuenta y la hora, a cualquiera que viera una tarjeta. Si
--                            varias tarjetas la piden a la vez, todas reciben la misma.
--   construir                captura_habilitada y panel_habilitado hablan de quien pregunta. Antes, con
--                            el panel encendido, quien vende fuera del piloto recibía un panel entero
--                            sin una sola cifra.
--   crear_contexto_consulta_metricas
--                            fuera del piloto contesta que no se mide, como registrar_evento_comportamiento.
--                            Antes daba un error 42501 en cada primer mensaje; se enviaba igual, pero el
--                            registro de Postgres se llenaba de rechazos que no lo eran.
--   piloto_vendedores        al sacar a alguien se vacían sus reportes ya cerrados: si vuelve, no se
--                            puede comparar un corte de antes con uno de después. Para que no se escape
--                            un reporte que se está cerrando en ese momento, obtener_metricas_vendedor
--                            toma el candado antes de mirar el piloto.
--
-- De ese commit quedan fuera tres cosas que no hacen falta para encenderlas: leer la configuración si
-- falta su fila (desde 20261221200000 no se puede borrar), el tope de 45 días de una sesión (vence a los
-- 30 minutos sin actividad y se borra con su última señal) y dejar de anotar en la auditoría que
-- administración abrió el panel cuando está apagado. Aquí se sigue anotando siempre.
--
-- QUÉ SE BORRA: solo la función iniciar_sesion_metricas(uuid), la de una entrada. No tiene datos y la
-- llama únicamente la app cuando se mide, así que va con la captura apagada. Dejarla sería dejar abierta
-- la puerta que esta migración cierra.
--
-- Requiere 20261222150000. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261223120000_metricas_solo_del_piloto_rollback.sql.
-- Prueba: scripts/test-metricas-sql.mjs.

SET LOCAL lock_timeout = '5s';

-- Parte de estos cuerpos: si uno vivo no es el revisado, no se aplica nada.
DO $$
DECLARE
  distintas text;
BEGIN
  SELECT string_agg(e.firma, ', ' ORDER BY e.firma) INTO distintas
  FROM (VALUES
    ('metricas_privadas.construir(uuid,integer)', 'dcfbe4c3c542c3329df645421610a86c'),
    ('public.iniciar_sesion_metricas(uuid)', 'c54c3d4640530ae967b00b0aa16c1e82'),
    ('public.crear_contexto_consulta_metricas(uuid,uuid)', 'f741bd34eadc2f07e7050fe07bb0e54c'),
    ('public.obtener_metricas_vendedor(integer)', '27a1a49d1bc67dd776a34b507db2dec2')
  ) AS e(firma, huella)
  LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(e.firma)
  WHERE md5(regexp_replace(p.prosrc, '\s+', '', 'g')) IS DISTINCT FROM e.huella;
  IF distintas IS NOT NULL THEN
    RAISE EXCEPTION 'El cuerpo vivo no es el revisado: %', distintas;
  END IF;
END;
$$;

DROP FUNCTION public.iniciar_sesion_metricas(uuid);

CREATE FUNCTION public.iniciar_sesion_metricas(p_publicacion_id uuid,p_sesion_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); s metricas_privadas.sesiones; BEGIN
  IF NOT (SELECT captura FROM metricas_privadas.configuracion WHERE id) OR NOT metricas_privadas.permitida(a,p_publicacion_id) THEN
    RETURN jsonb_build_object('habilitada',false,'sesion_id',NULL,'vence_en',NULL); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('metricas:sesion:'||a::text,0));
  UPDATE metricas_privadas.sesiones SET vence_en=now()+interval '30 minutes'
    WHERE id=p_sesion_id AND actor=a AND vence_en>now() RETURNING * INTO s;
  -- Varias tarjetas preguntan a la vez: la primera abre la sesion y las demas reciben esa misma.
  IF s.id IS NULL THEN SELECT * INTO s FROM metricas_privadas.sesiones
    WHERE actor=a AND creada_en>now()-interval '10 seconds' ORDER BY creada_en DESC LIMIT 1; END IF;
  IF s.id IS NULL THEN
    IF (SELECT count(*) FROM metricas_privadas.sesiones WHERE actor=a AND creada_en>now()-interval '1 day')>=100 THEN
      RETURN jsonb_build_object('habilitada',false,'sesion_id',NULL,'vence_en',NULL); END IF;
    INSERT INTO metricas_privadas.sesiones(actor) VALUES(a) RETURNING * INTO s;
  END IF;
  RETURN jsonb_build_object('habilitada',true,'sesion_id',s.id,'vence_en',s.vence_en);
END $$;
REVOKE ALL ON FUNCTION public.iniciar_sesion_metricas(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.iniciar_sesion_metricas(uuid,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.crear_contexto_consulta_metricas(p_chat_id uuid,p_publicacion_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); c metricas_privadas.contextos; BEGIN
  IF NOT (SELECT captura FROM metricas_privadas.configuracion WHERE id) THEN
    RETURN jsonb_build_object('contexto_id',NULL,'estado','desactivado'); END IF;
  IF NOT metricas_privadas.permitida(a,p_publicacion_id) OR NOT EXISTS(
    SELECT 1 FROM public.chats ch JOIN public.products_services p ON p.id=p_publicacion_id
    WHERE ch.id=p_chat_id AND a IN(ch.comprador_id,ch.vendedor_id)
      AND p.creador_id IN(ch.comprador_id,ch.vendedor_id)) THEN
    RETURN jsonb_build_object('contexto_id',NULL,'estado','desactivado'); END IF;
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

CREATE OR REPLACE FUNCTION metricas_privadas.construir(p_vendedor uuid,p_dias integer) RETURNS jsonb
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
      AND metricas_privadas.externa(s.seller_id) AND (metricas_privadas.externa(s.buyer_id)
        OR (p_vendedor IS NOT NULL AND EXISTS(SELECT 1 FROM actividad_panel_privada.cuentas_reales c WHERE c.id=s.buyer_id)));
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
          AND (p_vendedor IS NULL OR s.seller_id=p_vendedor) AND metricas_privadas.externa(s.seller_id) AND (metricas_privadas.externa(s.buyer_id)
            OR (p_vendedor IS NOT NULL AND EXISTS(SELECT 1 FROM actividad_panel_privada.cuentas_reales c WHERE c.id=s.buyer_id))) GROUP BY s.product_id),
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

CREATE OR REPLACE FUNCTION public.obtener_metricas_vendedor(p_dias integer DEFAULT 30) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); BEGIN
  IF a IS NULL OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=a AND es_vendedor AND NOT is_hidden) THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE='42501'; END IF;
  -- Antes de mirar el piloto: quien sale de el espera a que este reporte se cierre y luego lo vacia.
  PERFORM pg_advisory_xact_lock(hashtextextended('metricas:publicacion:'||a::text,0));
  RETURN metricas_privadas.congelar(a,metricas_privadas.construir(a,p_dias));
END $$;

CREATE FUNCTION metricas_privadas.revocar_vendedor_piloto() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN
  IF TG_OP='UPDATE' AND NEW.vendedor_id=OLD.vendedor_id THEN RETURN OLD; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('metricas:publicacion:'||OLD.vendedor_id::text,0));
  UPDATE metricas_privadas.publicaciones_cerradas SET revocada=true,contenido=NULL WHERE ambito=OLD.vendedor_id::text;
  RETURN OLD;
  -- Como revocar_publicaciones: borrar una cuenta no puede fallar por esto. Se anota y el panel se apaga.
  EXCEPTION WHEN OTHERS THEN PERFORM metricas_privadas.fallo('revocacion');
    UPDATE metricas_privadas.configuracion SET panel=false WHERE id; RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION metricas_privadas.revocar_vendedor_piloto() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION metricas_privadas.revocar_vendedor_piloto() TO service_role;
CREATE TRIGGER metricas_revocar_vendedor_piloto AFTER DELETE OR UPDATE OF vendedor_id ON metricas_privadas.piloto_vendedores
  FOR EACH ROW EXECUTE FUNCTION metricas_privadas.revocar_vendedor_piloto();

NOTIFY pgrst, 'reload schema';
