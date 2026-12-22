-- La lista de oposición vale para todas las estadísticas, y las visitas diarias ya caducan.
--
-- Quien se opone a las estadísticas queda en actividad_panel_privada.interacciones_exclusiones
-- (20261216090000). Interacciones, Categorías y las métricas de comportamiento ya la respetan. Esta
-- migración la lleva a presencia, actividad, activación, compras, ventas y resultados del día:
--
--   Cada cifra cuenta a una persona. Si esa persona se opuso, sale. Si se opuso la otra persona de la
--   venta o del chat, la cifra se queda y no dice con quién fue: basta con que sea una cuenta real.
--   En las tablas propias de las estadísticas no se guarda nada de lo que hace quien se opuso. Quedan,
--   21 días, la bitácora de qué cuentas consultó cada admin y los toques de otras personas en sus
--   publicaciones. Anotar un toque de compra contesta lo mismo se guarde o no.
--
-- En metricas_semanales_externas() y metricas_resumen_externas() solo cambian las personas activas y las
-- visitas. Lo demás son totales del negocio y se queda igual: cuentas, vendedores nuevos y con
-- publicación, publicaciones, miembros de comunidades, chats, solicitudes, ventas, volumen y reseñas.
-- Tampoco cambian los cortes ya cerrados ni Respuesta a consultas, que mide a dos personas a la vez y ya
-- quedaba fuera entera si una se opuso.
--
-- actividad_diaria guarda qué días entró cada cuenta y no caducaba. Ahora dura 45 días, como
-- metricas_privadas: con los 21 del panel no saldría la cifra de 30 días. Se borra por semanas
-- completas y antes se anota cuántas personas entraron cada día y cada semana, sin decir quiénes.
-- OJO: la tarea corre cada hora; su primera pasada borra lo que ya pasó del plazo y no se recupera. El
-- total que queda ya no se corrige: las cuentas de prueba se marcan en cuentas_internas antes.
-- La hora de los rechazos (20261221220000) tampoco caducaba: 21 días, como el resto del panel.
--
-- Cómo atender una oposición: docs/ESTADISTICAS-ADMIN-ACCIONES.md.
-- Requiere 20261221200000. Va antes de 20261223110000, que parte de los cuerpos que esta deja.
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261222150000_oposicion_en_estadisticas_rollback.sql.
-- Prueba: scripts/test-oposicion-estadisticas-sql.mjs.

SET LOCAL lock_timeout = '5s';

-- Las funciones se reescriben enteras: si una viva no es la revisada, no se aplica nada.
DO $$
DECLARE
  distintas text;
BEGIN
  SELECT string_agg(e.firma, ', ' ORDER BY e.firma) INTO distintas
  FROM (VALUES
    ('public.registrar_presencia_panel()', 'a48eba7f5ada6f1ba34aa61a542ad2f2'),
    ('public.actualizar_presencia_panel(uuid,integer,boolean)', '3e62376d99ee25893bc4c0b8a6801684'),
    ('public.obtener_presencia_panel()', 'a45aa4f1e463e4cd0d7e0a542acb3819'),
    ('actividad_panel_privada.purgar_presencia()', '4b9e7e6b8ad6879536ffa215d87eac23'),
    ('public.marcar_visto()', 'b13fa0d50fd1f039105228412aad0a1d'),
    ('actividad_panel_privada.acciones_diarias(timestamptz,timestamptz)', '57de1719d93a61338094e246eac0d868'),
    ('public.obtener_actividad_panel(date,date)', '1283d32191d8b43e1e924b97343872a4'),
    ('public.metricas_semanales_externas(integer)', 'a7ad6d6db840b9251abed7434a21d490'),
    ('public.metricas_resumen_externas()', 'f9779d997a931074a175cfd56566fe32'),
    ('actividad_panel_privada.activacion_registrar_publicacion()', '79b89bf760c1c1213bc4dfec492f1841'),
    ('actividad_panel_privada.activacion_revisar_dia(date)', 'adf311ec867bcb245425823a6c90c216'),
    ('actividad_panel_privada.activacion_cerrar_cohorte()', 'd952cb191b283f3e1ac04a1c49788a91'),
    ('actividad_panel_privada.activacion_purgar()', '723eb8217a2d14e85f61d958a21efd16'),
    ('actividad_panel_privada.compra_cuenta_externa(uuid)', 'b8d28e17ff86e78179a7711f63d60b12'),
    ('actividad_panel_privada.compra_purgar()', 'eda09490587d3681224fc6ad74816150'),
    ('public.registrar_toque_compra_panel(uuid,uuid)', '8a08f6415450cb561a251d22b1fb340d'),
    ('public.registrar_chat_compra_panel(uuid,uuid)', '3098323c12c9836569f6a039dba3ae3f'),
    ('actividad_panel_privada.interacciones_purgar()', 'ae63e36062079477506d5d705d46612d'),
    ('public.obtener_estadisticas_ventas_chat()', '039095d16acb41034fc63239e7327a95'),
    ('public.obtener_estadisticas_dominio_panel()', 'bdc2a4340eff826c39bbac5b79b11289'),
    ('actividad_panel_privada.registrar_solicitud_rechazada()', '6a25ae342e479e150c9cd724f15f6876'),
    ('metricas_privadas.construir(uuid,integer)', 'e5a4d1bfe4d5e93a538ee6556fd614a9'),
    ('public.obtener_metricas_admin(integer)', 'fa68de66a164ed9f3610fd0704f6dbe3'),
    ('metricas_privadas.externa(uuid)', '86693208b1c6257c27f3962fbfa9fe04'),
    ('metricas_privadas.purgar()', '4d26318d784a1fb3c69e7dda907910c6')
  ) AS e(firma, huella)
  LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(e.firma)
  WHERE md5(regexp_replace(p.prosrc, '\s+', '', 'g')) IS DISTINCT FROM e.huella;
  IF distintas IS NOT NULL THEN
    RAISE EXCEPTION 'El cuerpo vivo no es el revisado: %', distintas;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 1. Lo nuevo
-- ---------------------------------------------------------------------------

-- Las mismas cuentas que interacciones_cuentas_externas, sin mirar la lista. Solo sirve para saber si
-- la otra persona de una venta o de un chat es real; para contar a alguien se usa la otra vista.
CREATE VIEW actividad_panel_privada.cuentas_reales AS
  SELECT p.id FROM public.profiles p
  JOIN auth.users u ON u.id = p.id
  WHERE p.is_hidden IS FALSE AND u.is_anonymous IS FALSE
    AND (u.email_confirmed_at IS NOT NULL OR u.phone_confirmed_at IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM public.cuentas_internas i WHERE i.user_id = p.id);

-- Cuántas cuentas externas entraron un día (dias = 1) o una semana desde su lunes (dias = 7).
CREATE TABLE IF NOT EXISTS actividad_panel_privada.visitas_totales (
  desde date NOT NULL,
  dias smallint NOT NULL CHECK (dias IN (1, 7)),
  personas integer NOT NULL CHECK (personas >= 0),
  PRIMARY KEY (desde, dias),
  CHECK (dias = 1 OR extract(isodow FROM desde) = 1)
);
ALTER TABLE actividad_panel_privada.visitas_totales ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION actividad_panel_privada.visitas_purgar() RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  -- Primer lunes que se conserva: se va entera cada semana que ya tuvo un día de hace 45.
  limite date := date_trunc('week', ((statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date - 45)::timestamp)::date + 7;
BEGIN
  -- Quien se opuso: lo suyo, sin esperar al plazo. Los totales ya anotados no dicen de quién son.
  DELETE FROM public.actividad_diaria a USING actividad_panel_privada.interacciones_exclusiones x WHERE a.user_id = x.usuario_id;

  INSERT INTO actividad_panel_privada.visitas_totales (desde, dias, personas)
  SELECT t.desde, t.dias, count(DISTINCT a.user_id) FILTER (
    WHERE EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = a.user_id)
      AND NOT EXISTS (SELECT 1 FROM public.cuentas_internas i WHERE i.user_id = a.user_id))
  FROM public.actividad_diaria a
  CROSS JOIN LATERAL (VALUES (a.dia, 1), (date_trunc('week', a.dia::timestamp)::date, 7)) AS t(desde, dias)
  WHERE a.dia < limite
  GROUP BY t.desde, t.dias
  ON CONFLICT (desde, dias) DO NOTHING;

  DELETE FROM public.actividad_diaria WHERE dia < limite;
END;
$$;

REVOKE ALL ON actividad_panel_privada.cuentas_reales, actividad_panel_privada.visitas_totales
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION actividad_panel_privada.visitas_purgar() FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Presencia: ni se anota ni se cuenta a quien se opuso
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.registrar_presencia_panel() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor uuid := auth.uid();
  instante timestamptz := statement_timestamp();
  iniciada boolean;
BEGIN
  SELECT presencia_iniciada INTO iniciada
    FROM actividad_panel_privada.configuracion WHERE id AND presencia_habilitada;
  IF NOT FOUND OR actor IS NULL OR auth.jwt()->>'is_anonymous' = 'true'
    OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = actor)
    OR EXISTS (SELECT 1 FROM public.cuentas_internas WHERE user_id = actor)
    OR EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_exclusiones WHERE usuario_id = actor) THEN
    RETURN false;
  END IF;

  INSERT INTO actividad_panel_privada.presencia AS anterior (user_id, vista_en)
    VALUES (actor, instante)
    ON CONFLICT (user_id) DO UPDATE SET vista_en = excluded.vista_en
    WHERE anterior.vista_en <= excluded.vista_en - interval '20 seconds';

  IF NOT iniciada THEN
    UPDATE actividad_panel_privada.configuracion SET presencia_iniciada = true
      WHERE id AND presencia_habilitada AND NOT presencia_iniciada;
  END IF;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.actualizar_presencia_panel(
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
    OR EXISTS (SELECT 1 FROM public.cuentas_internas WHERE user_id = actor AND tipo <> 'equipo')
    OR EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_exclusiones WHERE usuario_id = actor) THEN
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
    AND NOT EXISTS (SELECT 1 FROM public.cuentas_internas i WHERE i.user_id = a.user_id AND i.tipo <> 'equipo')
    AND NOT EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_exclusiones x WHERE x.usuario_id = a.user_id);

  -- El conteo exacto se autoriza sólo para la presencia actual. El historial
  -- y las demás métricas conservan su protección de muestras pequeñas.
  RETURN jsonb_build_object('estado', 'disponible', 'total', activos);
END;
$$;

CREATE OR REPLACE FUNCTION actividad_panel_privada.purgar_presencia() RETURNS void
LANGUAGE sql SET search_path = '' AS $$
  -- Quien se opuso: lo suyo, sin esperar al plazo.
  DELETE FROM actividad_panel_privada.presencia p USING actividad_panel_privada.interacciones_exclusiones x WHERE p.user_id = x.usuario_id;
  DELETE FROM actividad_panel_privada.presencia_sesiones s USING actividad_panel_privada.interacciones_exclusiones x WHERE s.user_id = x.usuario_id;
  DELETE FROM actividad_panel_privada.presencia WHERE vista_en < statement_timestamp() - interval '2 hours';
  DELETE FROM actividad_panel_privada.presencia_sesiones
    WHERE actualizada_en < statement_timestamp() - interval '2 hours';
$$;

-- ---------------------------------------------------------------------------
-- 3. Actividad y visitas: sale quien se opuso; quien trató con esa persona se queda
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.marcar_visto()
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  INSERT INTO public.actividad_diaria (user_id, dia)
  SELECT (SELECT auth.uid()), (now() AT TIME ZONE 'America/Mexico_City')::date
   WHERE (SELECT auth.uid()) IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_exclusiones x WHERE x.usuario_id = (SELECT auth.uid()))
  ON CONFLICT (user_id, dia) DO NOTHING;
$function$;

CREATE OR REPLACE FUNCTION actividad_panel_privada.acciones_diarias(p_desde timestamptz, p_hasta timestamptz)
RETURNS TABLE (dia date, total bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH externas AS MATERIALIZED (
    SELECT p.id FROM public.profiles p
    WHERE NOT EXISTS (SELECT 1 FROM public.cuentas_internas i WHERE i.user_id = p.id)
  ), acciones AS (
    SELECT ps.creador_id AS user_id, ps.created_at AS en
    FROM public.products_services ps
    WHERE ps.estatus <> 'borrador' AND ps.created_at >= p_desde AND ps.created_at < p_hasta
    UNION ALL
    SELECT m.autor_id, m.created_at
    FROM public.messages m JOIN public.chats c ON c.id = m.chat_id
    WHERE m.message_type = 'user_text' AND m.created_at >= p_desde AND m.created_at < p_hasta
      AND c.comprador_id IN (SELECT id FROM externas) AND c.vendedor_id IN (SELECT id FROM externas)
    UNION ALL
    SELECT r.buyer_id, r.created_at FROM public.purchase_requests r
    WHERE r.created_at >= p_desde AND r.created_at < p_hasta
    UNION ALL
    SELECT rr.seller_id, rr.created_at
    FROM public.request_responses rr JOIN public.purchase_requests r ON r.id = rr.request_id
    WHERE rr.created_at >= p_desde AND rr.created_at < p_hasta AND r.buyer_id IN (SELECT id FROM externas)
    UNION ALL
    SELECT f.usuario_id, f.created_at
    FROM public.favorites f JOIN public.products_services ps ON ps.id = f.producto_id
    WHERE f.created_at >= p_desde AND f.created_at < p_hasta AND ps.creador_id IN (SELECT id FROM externas)
    UNION ALL
    SELECT sf.follower_id, sf.created_at FROM public.store_follows sf
    WHERE sf.created_at >= p_desde AND sf.created_at < p_hasta AND sf.store_id IN (SELECT id FROM externas)
    UNION ALL
    SELECT s.seller_id, s.seller_confirmed_at FROM public.sale_confirmations s
    WHERE s.seller_confirmed_at >= p_desde AND s.seller_confirmed_at < p_hasta AND s.buyer_id IN (SELECT id FROM externas)
    UNION ALL
    SELECT s.buyer_id, s.buyer_confirmed_at FROM public.sale_confirmations s
    WHERE s.buyer_confirmed_at >= p_desde AND s.buyer_confirmed_at < p_hasta AND s.seller_id IN (SELECT id FROM externas)
    UNION ALL
    SELECT rv.reviewer_id, rv.created_at FROM public.reviews rv
    WHERE rv.created_at >= p_desde AND rv.created_at < p_hasta AND rv.reviewed_id IN (SELECT id FROM externas)
    UNION ALL
    SELECT cp.author_id, cp.created_at FROM public.community_posts cp
    WHERE cp.created_at >= p_desde AND cp.created_at < p_hasta
  )
  SELECT (a.en AT TIME ZONE 'America/Mexico_City')::date, count(DISTINCT a.user_id)
  FROM acciones a JOIN externas e ON e.id = a.user_id
  WHERE NOT EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_exclusiones x WHERE x.usuario_id = a.user_id)
  GROUP BY 1;
$$;

CREATE OR REPLACE FUNCTION public.obtener_actividad_panel(p_inicio date, p_fin date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  hoy date := (statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date;
  fecha_ayer date := hoy - 1;
  zona constant text := 'America/Mexico_City';
  respuesta jsonb;
BEGIN
  IF NOT actividad_panel_privada.es_admin_aal2() THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;

  IF p_inicio IS NULL OR p_fin IS NULL OR p_inicio < hoy - 400 OR p_inicio > hoy
    OR p_fin <= p_inicio OR p_fin > hoy + 1 THEN
    RAISE EXCEPTION 'Periodo inválido' USING ERRCODE = '22023';
  END IF;
  IF p_fin - p_inicio > 31 THEN
    RAISE EXCEPTION 'Periodo inválido' USING ERRCODE = '22023';
  END IF;

  WITH externas AS MATERIALIZED (
    SELECT p.id FROM public.profiles p
    WHERE NOT EXISTS (SELECT 1 FROM public.cuentas_internas i WHERE i.user_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_exclusiones x WHERE x.usuario_id = p.id)
  ), poblacion AS (
    SELECT count(*) AS total FROM externas
  ), fechas AS (
    SELECT p_inicio + n AS dia FROM generate_series(0, p_fin - p_inicio - 1) AS n
    UNION
    SELECT fecha_ayer
  ), acciones AS (
    SELECT * FROM actividad_panel_privada.acciones_diarias(
      p_inicio::timestamp AT TIME ZONE zona, p_fin::timestamp AT TIME ZONE zona
    )
    UNION ALL
    SELECT a.* FROM (SELECT fecha_ayer AS dia WHERE fecha_ayer < p_inicio OR fecha_ayer >= p_fin) ayer_fuera
    CROSS JOIN LATERAL actividad_panel_privada.acciones_diarias(
      ayer_fuera.dia::timestamp AT TIME ZONE zona, (ayer_fuera.dia + 1)::timestamp AT TIME ZONE zona
    ) a
  ), visitas AS (
    SELECT f.dia, count(e.id) AS total
    FROM fechas f JOIN public.actividad_diaria ad ON ad.dia = f.dia
    LEFT JOIN externas e ON e.id = ad.user_id
    WHERE NOT EXISTS (SELECT 1 FROM actividad_panel_privada.visitas_totales t WHERE t.desde = f.dia AND t.dias = 1)
    GROUP BY f.dia
    UNION ALL
    -- Pasado el plazo solo queda el total del día.
    SELECT f.dia, t.personas
    FROM fechas f JOIN actividad_panel_privada.visitas_totales t ON t.desde = f.dia AND t.dias = 1
  ), publicadas AS (
    SELECT f.dia,
      actividad_panel_privada.conteo_publicable(coalesce(a.total, CASE WHEN v.dia IS NOT NULL THEN 0 END), p.total) AS activos,
      actividad_panel_privada.conteo_publicable(v.total, p.total) AS visitas
    FROM fechas f CROSS JOIN poblacion p
    LEFT JOIN acciones a ON a.dia = f.dia
    LEFT JOIN visitas v ON v.dia = f.dia
  )
  SELECT jsonb_build_object(
    'dias', jsonb_agg(jsonb_build_object('dia', to_char(dia, 'YYYY-MM-DD'), 'activos', activos, 'visitas', visitas) ORDER BY dia)
      FILTER (WHERE dia >= p_inicio AND dia < p_fin),
    'ayer', max(activos) FILTER (WHERE dia = fecha_ayer)
  ) INTO respuesta FROM publicadas;

  RETURN respuesta;
END;
$$;

CREATE OR REPLACE FUNCTION public.metricas_semanales_externas(p_semanas integer DEFAULT 12)
 RETURNS TABLE (
   semana               date,
   cuentas_nuevas       integer,
   cuentas_acumuladas   integer,
   publicaciones_nuevas integer,
   vendedores_nuevos    integer,
   vendedores_activos   integer,
   compradores_activos  integer,
   usuarios_activos     integer,
   usuarios_con_visita  integer,
   chats_iniciados      integer,
   chats_calificados    integer,
   solicitudes_nuevas   integer,
   ventas_completadas   integer,
   gmv_mxn              numeric,
   resenas              integer
 )
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
WITH
parametros AS (
  SELECT GREATEST(1, LEAST(COALESCE(p_semanas, 12), 260)) AS n,
         date_trunc('week', now() AT TIME ZONE 'America/Mexico_City')::date AS esta_semana
),
semanas AS (
  SELECT (p.esta_semana - 7 * g)::date AS semana
    FROM parametros p, generate_series(0, p.n - 1) AS g
),
externas AS (
  SELECT pr.id, pr.created_at
    FROM public.profiles pr
   WHERE NOT EXISTS (SELECT 1 FROM public.cuentas_internas ci WHERE ci.user_id = pr.id)
),
acciones AS (
  SELECT ps.creador_id AS user_id, 'vendedor' AS rol, ps.created_at AS en
    FROM public.products_services ps
   WHERE ps.estatus <> 'borrador'
  UNION ALL
  SELECT m.autor_id, CASE WHEN m.autor_id = c.vendedor_id THEN 'vendedor' ELSE 'comprador' END, m.created_at
    FROM public.messages m
    JOIN public.chats c ON c.id = m.chat_id
   WHERE m.message_type = 'user_text'
     AND c.comprador_id IN (SELECT id FROM externas)
     AND c.vendedor_id  IN (SELECT id FROM externas)
  UNION ALL
  SELECT r.buyer_id, 'comprador', r.created_at
    FROM public.purchase_requests r
  UNION ALL
  SELECT rr.seller_id, 'vendedor', rr.created_at
    FROM public.request_responses rr
    JOIN public.purchase_requests r ON r.id = rr.request_id
   WHERE r.buyer_id IN (SELECT id FROM externas)
  UNION ALL
  SELECT f.usuario_id, 'comprador', f.created_at
    FROM public.favorites f
    JOIN public.products_services ps ON ps.id = f.producto_id
   WHERE ps.creador_id IN (SELECT id FROM externas)
  UNION ALL
  SELECT sf.follower_id, 'comprador', sf.created_at
    FROM public.store_follows sf
   WHERE sf.store_id IN (SELECT id FROM externas)
  UNION ALL
  SELECT s.seller_id, 'vendedor', s.seller_confirmed_at
    FROM public.sale_confirmations s
   WHERE s.buyer_id IN (SELECT id FROM externas)
  UNION ALL
  SELECT s.buyer_id, 'comprador', s.buyer_confirmed_at
    FROM public.sale_confirmations s
   WHERE s.seller_id IN (SELECT id FROM externas)
  UNION ALL
  SELECT rv.reviewer_id, CASE WHEN rv.review_type = 'seller_to_buyer' THEN 'vendedor' ELSE 'comprador' END, rv.created_at
    FROM public.reviews rv
   WHERE rv.reviewed_id IN (SELECT id FROM externas)
  UNION ALL
  SELECT cp.author_id, 'comunidad', cp.created_at
    FROM public.community_posts cp
),
acciones_externas AS (
  SELECT a.user_id, a.rol,
         date_trunc('week', a.en AT TIME ZONE 'America/Mexico_City')::date AS semana
    FROM acciones a
   WHERE a.en IS NOT NULL
     AND a.user_id IN (SELECT id FROM externas)
     AND NOT EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_exclusiones x WHERE x.usuario_id = a.user_id)
),
primera_publicacion AS (
  SELECT ps.creador_id,
         date_trunc('week', min(ps.created_at) AT TIME ZONE 'America/Mexico_City')::date AS semana
    FROM public.products_services ps
   WHERE ps.estatus <> 'borrador'
     AND ps.creador_id IN (SELECT id FROM externas)
   GROUP BY ps.creador_id
),
chats_externos AS (
  SELECT c.id,
         date_trunc('week', c.created_at AT TIME ZONE 'America/Mexico_City')::date AS semana_inicio,
         (SELECT min(m.created_at) FROM public.messages m
           WHERE m.chat_id = c.id AND m.autor_id = c.comprador_id AND m.message_type = 'user_text') AS primero_comprador,
         (SELECT min(m.created_at) FROM public.messages m
           WHERE m.chat_id = c.id AND m.autor_id = c.vendedor_id AND m.message_type = 'user_text') AS primero_vendedor
    FROM public.chats c
   WHERE c.comprador_id IN (SELECT id FROM externas)
     AND c.vendedor_id  IN (SELECT id FROM externas)
),
ventas_externas AS (
  SELECT date_trunc('week', s.completed_at AT TIME ZONE 'America/Mexico_City')::date AS semana,
         s.precio_acordado
    FROM public.sale_confirmations s
   WHERE s.status = 'completed'
     AND s.completed_at IS NOT NULL
     AND s.seller_id IN (SELECT id FROM externas)
     AND s.buyer_id  IN (SELECT id FROM externas)
)
SELECT
  w.semana,
  (SELECT count(*) FROM externas e
    WHERE date_trunc('week', e.created_at AT TIME ZONE 'America/Mexico_City')::date = w.semana)::integer,
  (SELECT count(*) FROM externas e
    WHERE (e.created_at AT TIME ZONE 'America/Mexico_City')::date < w.semana + 7)::integer,
  (SELECT count(*) FROM public.products_services ps
    WHERE ps.estatus <> 'borrador'
      AND ps.creador_id IN (SELECT id FROM externas)
      AND date_trunc('week', ps.created_at AT TIME ZONE 'America/Mexico_City')::date = w.semana)::integer,
  (SELECT count(*) FROM primera_publicacion pp WHERE pp.semana = w.semana)::integer,
  (SELECT count(DISTINCT ae.user_id) FROM acciones_externas ae
    WHERE ae.semana = w.semana AND ae.rol = 'vendedor')::integer,
  (SELECT count(DISTINCT ae.user_id) FROM acciones_externas ae
    WHERE ae.semana = w.semana AND ae.rol = 'comprador')::integer,
  (SELECT count(DISTINCT ae.user_id) FROM acciones_externas ae
    WHERE ae.semana = w.semana)::integer,
  -- Pasado el plazo solo queda el total de la semana.
  COALESCE(
    (SELECT t.personas FROM actividad_panel_privada.visitas_totales t WHERE t.desde = w.semana AND t.dias = 7),
    (SELECT count(DISTINCT ad.user_id) FROM public.actividad_diaria ad
      WHERE ad.user_id IN (SELECT id FROM externas)
        AND NOT EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_exclusiones x WHERE x.usuario_id = ad.user_id)
        AND ad.dia >= w.semana AND ad.dia < w.semana + 7))::integer,
  (SELECT count(*) FROM chats_externos ce WHERE ce.semana_inicio = w.semana)::integer,
  (SELECT count(*) FROM chats_externos ce
    WHERE ce.primero_comprador IS NOT NULL AND ce.primero_vendedor IS NOT NULL
      AND date_trunc('week', GREATEST(ce.primero_comprador, ce.primero_vendedor) AT TIME ZONE 'America/Mexico_City')::date = w.semana)::integer,
  (SELECT count(*) FROM public.purchase_requests r
    WHERE r.buyer_id IN (SELECT id FROM externas)
      AND date_trunc('week', r.created_at AT TIME ZONE 'America/Mexico_City')::date = w.semana)::integer,
  (SELECT count(*) FROM ventas_externas v WHERE v.semana = w.semana)::integer,
  (SELECT COALESCE(sum(v.precio_acordado), 0) FROM ventas_externas v WHERE v.semana = w.semana),
  (SELECT count(*) FROM public.reviews rv
    WHERE rv.reviewer_id IN (SELECT id FROM externas)
      AND rv.reviewed_id IN (SELECT id FROM externas)
      AND date_trunc('week', rv.created_at AT TIME ZONE 'America/Mexico_City')::date = w.semana)::integer
FROM semanas w
ORDER BY w.semana;
$function$;

CREATE OR REPLACE FUNCTION public.metricas_resumen_externas()
 RETURNS TABLE (
   cuentas_externas            integer,
   vendedores_con_publicacion  integer,
   publicaciones_visibles      integer,
   ventas_entre_independientes integer,
   gmv_mxn                     numeric,
   chats_calificados           integer,
   solicitudes_abiertas        integer,
   miembros_de_comunidades     integer,
   usuarios_con_visita_7d      integer,
   usuarios_con_visita_30d     integer
 )
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
WITH
externas AS (
  SELECT pr.id, pr.is_hidden
    FROM public.profiles pr
   WHERE NOT EXISTS (SELECT 1 FROM public.cuentas_internas ci WHERE ci.user_id = pr.id)
),
visibles AS (
  SELECT ps.id, ps.creador_id
    FROM public.products_services ps
    JOIN externas e ON e.id = ps.creador_id AND NOT e.is_hidden
   WHERE ps.estatus = 'disponible' AND NOT ps.is_hidden
),
ventas AS (
  SELECT s.precio_acordado
    FROM public.sale_confirmations s
   WHERE s.status = 'completed'
     AND s.seller_id IN (SELECT id FROM externas)
     AND s.buyer_id  IN (SELECT id FROM externas)
),
hoy AS (
  SELECT (now() AT TIME ZONE 'America/Mexico_City')::date AS dia
)
SELECT
  (SELECT count(*) FROM externas)::integer,
  (SELECT count(DISTINCT v.creador_id) FROM visibles v)::integer,
  (SELECT count(*) FROM visibles)::integer,
  (SELECT count(*) FROM ventas)::integer,
  (SELECT COALESCE(sum(precio_acordado), 0) FROM ventas),
  (SELECT count(*) FROM public.chats c
    WHERE c.comprador_id IN (SELECT id FROM externas)
      AND c.vendedor_id  IN (SELECT id FROM externas)
      AND EXISTS (SELECT 1 FROM public.messages m
                   WHERE m.chat_id = c.id AND m.autor_id = c.comprador_id AND m.message_type = 'user_text')
      AND EXISTS (SELECT 1 FROM public.messages m
                   WHERE m.chat_id = c.id AND m.autor_id = c.vendedor_id AND m.message_type = 'user_text'))::integer,
  (SELECT count(*) FROM public.purchase_requests r
    WHERE r.status = 'open' AND r.expires_at > now()
      AND r.buyer_id IN (SELECT id FROM externas))::integer,
  (SELECT count(DISTINCT m.user_id) FROM public.community_members m
    WHERE m.left_at IS NULL AND m.user_id IN (SELECT id FROM externas))::integer,
  (SELECT count(DISTINCT ad.user_id) FROM public.actividad_diaria ad, hoy
    WHERE ad.dia > hoy.dia - 7 AND ad.user_id IN (SELECT id FROM externas)
      AND NOT EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_exclusiones x WHERE x.usuario_id = ad.user_id))::integer,
  (SELECT count(DISTINCT ad.user_id) FROM public.actividad_diaria ad, hoy
    WHERE ad.dia > hoy.dia - 30 AND ad.user_id IN (SELECT id FROM externas)
      AND NOT EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_exclusiones x WHERE x.usuario_id = ad.user_id))::integer;
$function$;

-- Leen la lista y los totales, que service_role no alcanza: por eso pasan a SECURITY DEFINER. Siguen
-- siendo solo suyas.
REVOKE ALL ON FUNCTION public.metricas_semanales_externas(integer), public.metricas_resumen_externas()
  FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Activación: quien se opuso no es un alta; haberle escrito sí activa a quien escribió
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION actividad_panel_privada.activacion_registrar_publicacion() RETURNS trigger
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
        AND NOT EXISTS (SELECT 1 FROM public.cuentas_internas i WHERE i.user_id = u.id)
        AND NOT EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_exclusiones x WHERE x.usuario_id = u.id)) THEN
    INSERT INTO actividad_panel_privada.activacion_primera_publicacion AS primera (usuario_id, publicada_en)
      VALUES (NEW.creador_id, instante)
      ON CONFLICT (usuario_id) DO UPDATE SET publicada_en = excluded.publicada_en
        WHERE excluded.publicada_en < primera.publicada_en;
  END IF;
  RETURN NEW;
END;
$$;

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

CREATE OR REPLACE FUNCTION actividad_panel_privada.activacion_cerrar_cohorte() RETURNS boolean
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
      AND NOT EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_exclusiones x WHERE x.usuario_id = u.id)
  )
  SELECT count(*), count(*) FILTER (WHERE primera.usuario_id IS NOT NULL OR EXISTS (
    SELECT 1
    FROM public.messages m
    JOIN public.chats c ON c.id = m.chat_id
    JOIN actividad_panel_privada.cuentas_reales contraparte ON contraparte.id = CASE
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

CREATE OR REPLACE FUNCTION actividad_panel_privada.activacion_purgar() RETURNS void
LANGUAGE sql SET search_path = '' AS $$
  -- Quien se opuso: lo suyo, sin esperar al plazo.
  DELETE FROM actividad_panel_privada.activacion_primera_publicacion p USING actividad_panel_privada.interacciones_exclusiones x WHERE p.usuario_id = x.usuario_id;
  DELETE FROM actividad_panel_privada.activacion_primera_publicacion
    WHERE publicada_en < statement_timestamp() - interval '21 days';
  DELETE FROM actividad_panel_privada.activacion_cobertura
    WHERE dia < (statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date - 21;
$$;

-- ---------------------------------------------------------------------------
-- 5. Compras: cada fila guarda a las dos personas, así que sale si se opuso cualquiera. Quien compra
--    recibe la misma respuesta se anote o no
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION actividad_panel_privada.compra_cuenta_externa(p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.users u
    JOIN public.profiles p ON p.id = u.id
    WHERE u.id = p_actor AND u.is_anonymous IS FALSE AND p.is_hidden IS FALSE
      AND (u.email_confirmed_at IS NOT NULL OR u.phone_confirmed_at IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM public.cuentas_internas i WHERE i.user_id = u.id)
      AND NOT EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_exclusiones x WHERE x.usuario_id = u.id)
  );
$$;

CREATE OR REPLACE FUNCTION actividad_panel_privada.compra_purgar() RETURNS void
LANGUAGE sql SET search_path = '' AS $$
  -- Quien se opuso: lo suyo, comprando o vendiendo, sin esperar al plazo.
  DELETE FROM actividad_panel_privada.compra_eventos c USING actividad_panel_privada.interacciones_exclusiones x WHERE x.usuario_id IN (c.actor_id, c.vendedor_id);
  DELETE FROM actividad_panel_privada.compra_eventos WHERE primero_en < statement_timestamp() - interval '21 days';
  DELETE FROM actividad_panel_privada.compra_cobertura
    WHERE dia < (statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date - 21;
$$;

CREATE OR REPLACE FUNCTION public.registrar_toque_compra_panel(p_clave uuid, p_producto_id uuid) RETURNS boolean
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
  -- Desde aquí contesta lo mismo se anote o no: la respuesta la recibe quien compra y no debe decirle
  -- nada de quien vende.
  SELECT creador_id INTO vendedor FROM public.products_services
    WHERE id = p_producto_id AND creador_id <> actor AND is_hidden IS FALSE AND estatus = 'disponible';
  IF vendedor IS NULL OR NOT actividad_panel_privada.compra_cuenta_externa(vendedor)
    OR EXISTS (SELECT 1 FROM public.user_blocks b
      WHERE (b.blocker_id, b.blocked_id) IN ((actor, vendedor), (vendedor, actor))) THEN
    RETURN true;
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
    RETURN true;
  END IF;

  -- Una apertura ya recibida puede preceder al toque hasta cinco minutos.
  -- No se reutiliza una clave que ya pertenece a otra ficha o a una intención antigua.
  IF EXISTS (SELECT 1 FROM public.messages m
    WHERE m.autor_id = actor AND m.clave_idempotencia = p_clave
      AND (m.publicacion_id IS DISTINCT FROM p_producto_id OR m.created_at < captura
        OR m.created_at < instante - interval '5 minutes')) THEN
    RETURN true;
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
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.registrar_chat_compra_panel(p_clave uuid, p_chat_id uuid) RETURNS boolean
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

  -- Desde aquí contesta lo mismo se anote o no: la respuesta la recibe quien compra y no debe decirle
  -- nada de quien vende.
  SELECT * INTO intencion FROM actividad_panel_privada.compra_intencion(actor, p_clave) i
    WHERE i.chat_id = p_chat_id AND i.visible IS TRUE AND i.creada_en >= captura
      AND i.creada_en <= instante AND i.creada_en > instante - interval '24 hours 5 minutes';
  IF NOT FOUND OR NOT actividad_panel_privada.compra_cuenta_externa(intencion.vendedor_id)
    OR EXISTS (SELECT 1 FROM public.user_blocks b WHERE (b.blocker_id, b.blocked_id)
      IN ((actor, intencion.vendedor_id), (intencion.vendedor_id, actor))) THEN
    RETURN true;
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
  RETURN true;
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. Interacciones: ya no se anotaban; ahora también se borra lo de antes. La hora de los rechazos
--    se purga aquí mismo y dura 21 días, como el resto del panel
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION actividad_panel_privada.interacciones_purgar() RETURNS void
LANGUAGE sql SET search_path = '' AS $$
  -- Quien se opuso: lo suyo, sin esperar al plazo. Los accesos se quedan: dicen qué consultó cada admin.
  DELETE FROM actividad_panel_privada.interacciones_eventos i USING actividad_panel_privada.interacciones_exclusiones x WHERE i.actor_id = x.usuario_id;
  DELETE FROM actividad_panel_privada.interacciones_autorizaciones a USING actividad_panel_privada.interacciones_exclusiones x WHERE a.usuario_id = x.usuario_id;
  DELETE FROM actividad_panel_privada.solicitudes_rechazadas z USING public.messages m, public.chats c, actividad_panel_privada.interacciones_exclusiones x
    WHERE m.id = z.mensaje_id AND c.id = m.chat_id AND x.usuario_id IN (c.comprador_id, c.vendedor_id);
  DELETE FROM actividad_panel_privada.solicitudes_rechazadas WHERE rechazada_en < statement_timestamp() - interval '21 days';
  DELETE FROM actividad_panel_privada.interacciones_eventos WHERE ocurrio_en < statement_timestamp() - interval '21 days';
  DELETE FROM actividad_panel_privada.interacciones_accesos WHERE consultado_en < statement_timestamp() - interval '21 days';
  DELETE FROM actividad_panel_privada.interacciones_autorizaciones WHERE hasta < statement_timestamp() - interval '21 days';
  DELETE FROM actividad_panel_privada.interacciones_cobertura
    WHERE dia < (statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date - 21;
$$;

-- ---------------------------------------------------------------------------
-- 7. Ventas y resultados del día: una venta también es de quien vende
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.obtener_estadisticas_ventas_chat() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  fin date := (statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date;
  inicio date := fin - 1;
  desde timestamptz := inicio::timestamp AT TIME ZONE 'America/Mexico_City';
  hasta timestamptz := fin::timestamp AT TIME ZONE 'America/Mexico_City';
  resultado jsonb;
BEGIN
  IF NOT actividad_panel_privada.es_admin_aal2()
    OR (auth.jwt()->>'is_anonymous') = 'true' THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;

  WITH externas AS MATERIALIZED (
    SELECT id FROM actividad_panel_privada.interacciones_cuentas_externas
  ), poblacion AS (
    SELECT count(*) AS cantidad FROM externas
  ), ventas AS MATERIALIZED (
    SELECT s.buyer_id, s.seller_id, s.initiated_by, s.created_at,
      s.buyer_confirmed, s.buyer_confirmed_at, s.seller_confirmed, s.seller_confirmed_at,
      s.status, s.completed_at, s.cancelled_by, s.cancelled_at
    FROM public.sale_confirmations s
    -- La pareja comparte un solo chat: quien figura como vendedor también puede comprar.
    JOIN public.chats c ON c.id = s.chat_id
      AND ((c.comprador_id = s.buyer_id AND c.vendedor_id = s.seller_id)
        OR (c.comprador_id = s.seller_id AND c.vendedor_id = s.buyer_id))
    JOIN actividad_panel_privada.cuentas_reales b ON b.id = s.buyer_id
    JOIN actividad_panel_privada.cuentas_reales v ON v.id = s.seller_id
    WHERE (s.created_at >= desde AND s.created_at < hasta)
       OR (s.buyer_confirmed_at >= desde AND s.buyer_confirmed_at < hasta)
       OR (s.seller_confirmed_at >= desde AND s.seller_confirmed_at < hasta)
       OR (s.completed_at >= desde AND s.completed_at < hasta)
       OR (s.cancelled_at >= desde AND s.cancelled_at < hasta)
  ), eventos AS (
    SELECT 'solicitadas' AS accion, initiated_by AS actor, created_at AS momento FROM ventas
    UNION ALL
    SELECT 'comprador', buyer_id, buyer_confirmed_at FROM ventas
      WHERE buyer_confirmed IS TRUE AND initiated_by <> buyer_id
    UNION ALL
    SELECT 'vendedor', seller_id, seller_confirmed_at FROM ventas
      WHERE seller_confirmed IS TRUE AND initiated_by <> seller_id
    UNION ALL
    SELECT 'completadas', seller_id, completed_at FROM ventas
      WHERE status = 'completed' AND buyer_confirmed IS TRUE AND seller_confirmed IS TRUE
    UNION ALL
    SELECT 'canceladas', cancelled_by, cancelled_at FROM ventas
      WHERE status = 'cancelled' AND cancelled_by IN (buyer_id, seller_id)
  ), conteos AS (
    SELECT accion, count(*) AS total, count(DISTINCT actor) AS personas
    FROM eventos JOIN externas x ON x.id = actor
    WHERE momento >= desde AND momento < hasta
    GROUP BY accion
  ), acciones(accion, orden) AS (
    VALUES ('solicitadas',1), ('comprador',2), ('vendedor',3), ('completadas',4), ('canceladas',5)
  ), filas AS (
    SELECT a.accion, a.orden, coalesce(c.total, 0) AS total,
      actividad_panel_privada.conteo_publicable(coalesce(c.personas, 0), p.cantidad) AS personas
    FROM acciones a LEFT JOIN conteos c USING (accion) CROSS JOIN poblacion p
  )
  SELECT jsonb_build_object('inicio', inicio, 'fin', fin, 'filas',
    jsonb_agg(jsonb_build_object('accion', accion,
      'total', CASE WHEN personas IS NOT NULL THEN total END,
      'personas', personas) ORDER BY orden)) INTO resultado FROM filas;
  RETURN resultado;
END;
$$;

CREATE OR REPLACE FUNCTION public.obtener_estadisticas_dominio_panel() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  fin date := (statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date;
  inicio date := fin - 1;
  desde timestamptz := inicio::timestamp AT TIME ZONE 'America/Mexico_City';
  hasta timestamptz := fin::timestamp AT TIME ZONE 'America/Mexico_City';
  resultado jsonb;
BEGIN
  IF NOT actividad_panel_privada.es_admin_aal2()
    OR (auth.jwt()->>'is_anonymous') = 'true' THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;

  WITH externas AS MATERIALIZED (
    SELECT id FROM actividad_panel_privada.interacciones_cuentas_externas
  ), poblacion AS (
    SELECT count(*) AS cantidad FROM externas
  ), conteos AS (
    SELECT 'solicitudes_creadas' AS accion, count(*) AS total, count(DISTINCT r.buyer_id) AS personas
    FROM public.purchase_requests r
    JOIN externas x ON x.id = r.buyer_id
    WHERE r.created_at >= desde AND r.created_at < hasta
    UNION ALL
    SELECT 'ofertas_enviadas', count(*), count(DISTINCT rr.seller_id)
    FROM public.request_responses rr
    JOIN public.purchase_requests r ON r.id = rr.request_id
    JOIN externas s ON s.id = rr.seller_id
    JOIN actividad_panel_privada.cuentas_reales b ON b.id = r.buyer_id
    WHERE rr.created_at >= desde AND rr.created_at < hasta
    UNION ALL
    SELECT 'mensajes_enviados', count(*), count(DISTINCT m.autor_id)
    FROM public.messages m
    JOIN public.chats c ON c.id = m.chat_id
    JOIN externas a ON a.id = m.autor_id
    JOIN actividad_panel_privada.cuentas_reales cp ON cp.id = CASE
      WHEN m.autor_id = c.comprador_id THEN c.vendedor_id
      WHEN m.autor_id = c.vendedor_id THEN c.comprador_id
    END
    WHERE m.message_type = 'user_text'
      AND m.is_hidden IS FALSE AND m.es_aviso_automatico IS FALSE
      AND m.created_at >= desde AND m.created_at < hasta
    UNION ALL
    SELECT 'comunidad_posts', count(*), count(DISTINCT p.author_id)
    FROM public.community_posts p
    JOIN externas x ON x.id = p.author_id
    WHERE p.parent_post_id IS NULL AND p.is_hidden IS FALSE
      AND p.created_at >= desde AND p.created_at < hasta
    UNION ALL
    SELECT 'comunidad_comentarios', count(*), count(DISTINCT p.author_id)
    FROM public.community_posts p
    JOIN externas x ON x.id = p.author_id
    WHERE p.parent_post_id IS NOT NULL AND p.is_hidden IS FALSE
      AND p.created_at >= desde AND p.created_at < hasta
    UNION ALL
    SELECT 'comunidad_miembros', count(*), count(DISTINCT cm.user_id)
    FROM public.community_members cm
    JOIN externas x ON x.id = cm.user_id
    WHERE cm.left_at IS NULL
      AND cm.joined_at >= desde AND cm.joined_at < hasta
    UNION ALL
    SELECT 'comunidad_invitaciones_creadas', count(*), count(DISTINCT ci.creada_por)
    FROM public.community_invites ci
    JOIN externas x ON x.id = ci.creada_por
    WHERE ci.created_at >= desde AND ci.created_at < hasta
    UNION ALL
    SELECT 'comunidad_invitaciones_canjeadas', count(*), count(DISTINCT cr.user_id)
    FROM public.community_invite_redemptions cr
    JOIN externas x ON x.id = cr.user_id
    WHERE cr.created_at >= desde AND cr.created_at < hasta
    UNION ALL
    SELECT 'comunidad_eventos_creados', count(*), count(DISTINCT ce.creado_por)
    FROM public.community_events ce
    JOIN externas x ON x.id = ce.creado_por
    WHERE ce.created_at >= desde AND ce.created_at < hasta
    UNION ALL
    SELECT 'comunidad_eventos_rsvps', count(*), count(DISTINCT er.user_id)
    FROM public.community_event_rsvps er
    JOIN externas x ON x.id = er.user_id
    WHERE er.created_at >= desde AND er.created_at < hasta
    UNION ALL
    SELECT 'enlaces_externos', count(*), count(DISTINCT cl.vendedor_id)
    FROM public.clics_enlaces_negocio cl
    JOIN externas x ON x.id = cl.vendedor_id
    WHERE cl.con_sesion IS TRUE
      AND cl.created_at >= desde AND cl.created_at < hasta
    UNION ALL
    SELECT 'citas_creadas', count(*), count(DISTINCT ap.buyer_id)
    FROM public.appointments ap
    JOIN externas b ON b.id = ap.buyer_id
    JOIN actividad_panel_privada.cuentas_reales v ON v.id = ap.seller_id
    WHERE ap.created_at >= desde AND ap.created_at < hasta
    UNION ALL
    SELECT 'resenas_enviadas', count(*), count(DISTINCT rv.reviewer_id)
    FROM public.reviews rv
    JOIN externas x ON x.id = rv.reviewer_id
    WHERE rv.is_hidden IS FALSE AND rv.visible IS TRUE
      AND rv.created_at >= desde AND rv.created_at < hasta
  ), acciones(accion, orden) AS (
    VALUES
      ('solicitudes_creadas', 1),
      ('ofertas_enviadas', 2),
      ('mensajes_enviados', 3),
      ('comunidad_posts', 4),
      ('comunidad_comentarios', 5),
      ('comunidad_miembros', 6),
      ('comunidad_invitaciones_creadas', 7),
      ('comunidad_invitaciones_canjeadas', 8),
      ('comunidad_eventos_creados', 9),
      ('comunidad_eventos_rsvps', 10),
      ('enlaces_externos', 11),
      ('citas_creadas', 12),
      ('resenas_enviadas', 13)
  ), filas AS (
    SELECT a.accion, a.orden, coalesce(c.total, 0) AS total,
      actividad_panel_privada.conteo_publicable(coalesce(c.personas, 0), p.cantidad) AS personas
    FROM acciones a
    LEFT JOIN conteos c USING (accion)
    CROSS JOIN poblacion p
  )
  SELECT jsonb_build_object(
    'inicio', to_char(inicio, 'YYYY-MM-DD'),
    'fin', to_char(fin, 'YYYY-MM-DD'),
    'filas', jsonb_agg(
      jsonb_build_object(
        'accion', accion,
        'total', CASE WHEN personas IS NOT NULL THEN total END,
        'personas', personas
      ) ORDER BY orden
    )
  ) INTO resultado
  FROM filas;

  RETURN resultado;
END;
$$;

-- ---------------------------------------------------------------------------
-- 8. La hora de un rechazo es de las dos personas: no se anota si se opuso cualquiera. Y si anotarla
--    falla, el rechazo se guarda igual
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION actividad_panel_privada.registrar_solicitud_rechazada() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO actividad_panel_privada.solicitudes_rechazadas (mensaje_id, rechazada_en)
  SELECT NEW.id, statement_timestamp()
  FROM public.chats c
  WHERE c.id = NEW.chat_id
    AND NOT EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_exclusiones x WHERE x.usuario_id IN (c.comprador_id, c.vendedor_id))
  ON CONFLICT (mensaje_id) DO NOTHING;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'no se anotó la hora del rechazo de la solicitud %: % (%)', NEW.id, SQLERRM, SQLSTATE;
  RETURN NULL;
END;
$$;

-- ---------------------------------------------------------------------------
-- 9. Reporte de métricas: quien vende ve todas sus ventas; el de administración no cambia de regla
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION metricas_privadas.construir(p_vendedor uuid,p_dias integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d date:=(now() AT TIME ZONE 'America/Mexico_City')::date;
  v_inicio timestamptz; v_fin timestamptz; v_op_inicio timestamptz; v_op_fin timestamptz; cfg metricas_privadas.configuracion;
  dia_inicio date; dia_fin date; dia_maduro date; estado text; vacia jsonb; resumen jsonb; filas jsonb; funnel jsonb; n integer;
BEGIN
  IF p_dias IS NULL OR p_dias NOT IN(7,30) THEN RAISE EXCEPTION 'Periodo inválido' USING ERRCODE='22023'; END IF;
  SELECT * INTO cfg FROM metricas_privadas.configuracion WHERE id;
  dia_inicio:=date_trunc('week',d::timestamp)::date-14;
  dia_fin:=dia_inicio+7;
  v_inicio:=dia_inicio::timestamp AT TIME ZONE 'America/Mexico_City';
  v_fin:=dia_fin::timestamp AT TIME ZONE 'America/Mexico_City';
  dia_maduro:=((v_fin+interval '168 hours'-interval '1 microsecond') AT TIME ZONE 'America/Mexico_City')::date+1;
  v_op_fin:=(d+1)::timestamp AT TIME ZONE 'America/Mexico_City';
  v_op_inicio:=(d+1-p_dias)::timestamp AT TIME ZONE 'America/Mexico_City';
  IF p_vendedor IS NULL THEN v_op_inicio:=v_inicio; v_op_fin:=v_fin; END IF;
  estado:=CASE WHEN NOT cfg.panel OR (p_vendedor IS NOT NULL AND NOT EXISTS(SELECT 1 FROM metricas_privadas.piloto_vendedores WHERE vendedor_id=p_vendedor))
    THEN 'sin_medicion' WHEN cfg.inicio>v_inicio THEN 'sin_medicion'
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
  IF cfg.panel AND (p_vendedor IS NULL OR EXISTS(SELECT 1 FROM metricas_privadas.piloto_vendedores WHERE vendedor_id=p_vendedor)) THEN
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
    'captura_habilitada',cfg.captura,'panel_habilitado',cfg.panel,'resumen',resumen,'publicaciones',filas,'embudo',funnel);
END $$;

CREATE OR REPLACE FUNCTION public.obtener_metricas_admin(p_dias integer DEFAULT 30) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); r jsonb; ini timestamptz; fin timestamptz; dia_inicio date; dia_fin date;
  cohorts jsonb; origins jsonb; census_state text; origin_state text; d7_state text; active_state text;
  visit_state text; role_state text; joint_safe boolean; v_activos bigint; v_visitas bigint; v_rol bigint; v_poblacion bigint;
  altas_publicadas bigint; visitantes_publicados bigint; BEGIN
  IF a IS NULL OR coalesce(auth.jwt()->>'aal','')<>'aal2' OR NOT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=a AND role='admin')
     OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=a AND NOT is_hidden) THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('metricas:publicacion:admin',0));
  INSERT INTO metricas_privadas.auditoria(actor,accion) VALUES(a,'lectura_panel_admin');
  r:=metricas_privadas.construir(NULL,p_dias); ini:=(r->'periodo'->>'inicio')::timestamptz; fin:=(r->'periodo'->>'fin')::timestamptz;
  dia_inicio:=(ini AT TIME ZONE 'America/Mexico_City')::date;
  dia_fin:=(fin AT TIME ZONE 'America/Mexico_City')::date;
  census_state:=CASE WHEN NOT (r->>'panel_habilitado')::boolean OR (r->>'inicio_cobertura')::timestamptz>ini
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
  -- The governed SQL counts activity and visits without internal accounts nor
  -- those who opted out. Use that same universe for their complement checks.
  SELECT count(*) INTO v_poblacion FROM public.profiles p
    WHERE NOT EXISTS(SELECT 1 FROM public.cuentas_internas c WHERE c.user_id=p.id)
      AND NOT EXISTS(SELECT 1 FROM actividad_panel_privada.interacciones_exclusiones x WHERE x.usuario_id=p.id);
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

-- ---------------------------------------------------------------------------
-- 10. Tarea de cada hora
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regprocedure('cron.schedule(text,text,text)') IS NOT NULL THEN
    PERFORM cron.schedule('vicino-purgar-visitas-diarias', '27 * * * *',
      'SELECT actividad_panel_privada.visitas_purgar()');
  END IF;
END;
$$;
