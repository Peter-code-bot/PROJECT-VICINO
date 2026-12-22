-- Reversión de 20261223234500_metricas_al_salir_del_piloto: lo medido vuelve a colgar del perfil y todos se
-- miden desde la misma fecha.
--
-- No borra ni recupera lo medido: conserva lo que hoy esté guardado. Lo que sí se pierde es desde cuándo está
-- cada quien en el piloto. Con esto aplicado, sacar a alguien deja lo suyo hasta 45 días, también en el
-- reporte de administración, y quien entre después ve «0» en semanas que no se le midieron.
--
-- Va antes que la reversión de 20261223120000. La de 20261202120000 lo quita todo y no la necesita.
-- Se aplica a mano y entera.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Si una migración posterior cambió una de estas funciones, no se revierte nada: la pisaría.
DO $$
DECLARE
  distintas text;
BEGIN
  SELECT string_agg(e.firma, ', ' ORDER BY e.firma) INTO distintas
  FROM (VALUES
    ('metricas_privadas.construir(uuid,integer)', '18d12a0117c6b33370f5cd64058ac238'),
    ('metricas_privadas.revocar_vendedor_piloto()', '3bcdf0156f14a5b08db5209cac45cb08')
  ) AS e(firma, huella)
  LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(e.firma)
  WHERE md5(regexp_replace(p.prosrc, '\s+', '', 'g')) IS DISTINCT FROM e.huella;
  IF distintas IS NOT NULL THEN
    RAISE EXCEPTION 'Cambió después de esta migración: %', distintas;
  END IF;
END;
$$;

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

CREATE OR REPLACE FUNCTION metricas_privadas.revocar_vendedor_piloto() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN
  IF TG_OP='UPDATE' AND NEW.vendedor_id=OLD.vendedor_id THEN RETURN OLD; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('metricas:publicacion:'||OLD.vendedor_id::text,0));
  UPDATE metricas_privadas.publicaciones_cerradas SET revocada=true,contenido=NULL WHERE ambito=OLD.vendedor_id::text;
  RETURN OLD;
  -- Como revocar_publicaciones: borrar una cuenta no puede fallar por esto. Se anota y el panel se apaga.
  EXCEPTION WHEN OTHERS THEN PERFORM metricas_privadas.fallo('revocacion');
    UPDATE metricas_privadas.configuracion SET panel=false WHERE id; RETURN OLD;
END $$;

ALTER TABLE metricas_privadas.contextos DROP CONSTRAINT contextos_vendedor_fkey,
  ADD CONSTRAINT contextos_vendedor_fkey FOREIGN KEY (vendedor) REFERENCES public.profiles(id) ON DELETE CASCADE;
ALTER TABLE metricas_privadas.hechos DROP CONSTRAINT hechos_vendedor_id_fkey,
  ADD CONSTRAINT hechos_vendedor_id_fkey FOREIGN KEY (vendedor_id) REFERENCES public.profiles(id) ON DELETE CASCADE;
ALTER TABLE metricas_privadas.episodios DROP CONSTRAINT episodios_vendedor_id_fkey,
  ADD CONSTRAINT episodios_vendedor_id_fkey FOREIGN KEY (vendedor_id) REFERENCES public.profiles(id) ON DELETE CASCADE;
ALTER TABLE metricas_privadas.senales DROP CONSTRAINT senales_vendedor_id_fkey,
  ADD CONSTRAINT senales_vendedor_id_fkey FOREIGN KEY (vendedor_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE metricas_privadas.piloto_vendedores DROP COLUMN desde;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261223234500';
COMMIT;
