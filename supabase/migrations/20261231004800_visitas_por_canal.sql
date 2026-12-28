-- Las visitas de una publicacion, contadas por el servidor, y por que enlace llegaron.
--
--   visitas_por_canal         por publicacion, dia de Puebla y canal, cuantas visitas. Es un total: no guarda quien vino, ni su
--                             red, ni su navegador, ni a que hora. El canal es uno de los cinco de «Enlace y QR» en la ficha
--                             (instagram, facebook, whatsapp, impreso, otro). Una visita sin canal no deja fila aqui.
--   contar_visita             suma una vista a una publicacion disponible y visible y, si llego por un enlace con canal, una visita
--                             a su dia. La llama solo el servidor (/api/publicaciones/visita), que ya reviso que sea una por persona
--                             y dia. p_visitante sirve para no contar a quien vende, y no se guarda. El canal de una cuenta
--                             interna, o de quien se opuso a las estadisticas, no se anota, como en los enlaces del negocio.
--   mis_visitas_por_canal     lo que ve quien vende en Estadisticas: los totales de lo suyo y sus cinco publicaciones con mas.
--
-- La publicacion no lleva llave foranea: si algun dia se quita, su total se queda sin dueno y nadie lo ve.
--
-- ORDEN CON LA WEB: esta va antes. La web de hoy no la usa. Despues de publicar va 20261231004900.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231004800_visitas_por_canal_rollback.sql
-- Prueba: scripts/test-visitas-por-canal-sql.ts

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.visitas_por_canal (
  publicacion_id uuid    NOT NULL,
  dia            date    NOT NULL,
  canal          text    NOT NULL,
  visitas        integer NOT NULL DEFAULT 1,
  PRIMARY KEY (publicacion_id, dia, canal),
  CONSTRAINT visitas_por_canal_canal_valido CHECK (canal IN ('instagram', 'facebook', 'whatsapp', 'impreso', 'otro')),
  CONSTRAINT visitas_por_canal_visitas_positivas CHECK (visitas > 0)
);

COMMENT ON TABLE public.visitas_por_canal IS
  'Total de visitas por publicacion, dia de Puebla y canal del enlace. Sin nada de quien vino. Escribe contar_visita; cada vendedor lee lo suyo.';

ALTER TABLE public.visitas_por_canal ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.visitas_por_canal FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.visitas_por_canal TO authenticated;

DO $regla$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy
                  WHERE polrelid = 'public.visitas_por_canal'::regclass AND polname = 'visitas_por_canal_quien_vende_lee_las_suyas') THEN
    CREATE POLICY visitas_por_canal_quien_vende_lee_las_suyas ON public.visitas_por_canal
      FOR SELECT TO authenticated
      USING (EXISTS (SELECT 1 FROM public.products_services p
                      WHERE p.id = visitas_por_canal.publicacion_id AND p.creador_id = (SELECT auth.uid())));
  END IF;
END
$regla$;

CREATE OR REPLACE FUNCTION public.contar_visita(p_publicacion uuid, p_visitante uuid DEFAULT NULL, p_canal text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
  UPDATE public.products_services SET vistas_count = vistas_count + 1
   WHERE id = p_publicacion AND estatus = 'disponible' AND is_hidden = false
     AND creador_id IS DISTINCT FROM p_visitante;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF p_canal IS NOT NULL THEN
    INSERT INTO public.visitas_por_canal AS v (publicacion_id, dia, canal)
    SELECT p_publicacion, (now() AT TIME ZONE 'America/Mexico_City')::date, p_canal
     WHERE NOT EXISTS (SELECT 1 FROM public.cuentas_internas i WHERE i.user_id = p_visitante)
       AND NOT EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_exclusiones e WHERE e.usuario_id = p_visitante)
    ON CONFLICT (publicacion_id, dia, canal) DO UPDATE SET visitas = v.visitas + 1;
  END IF;
  RETURN true;
END;
$function$;

COMMENT ON FUNCTION public.contar_visita(uuid, uuid, text) IS
  'Suma una visita a una publicacion disponible y visible, y a su canal si trae. No cuenta a quien vende. La llama solo el servidor.';

REVOKE ALL ON FUNCTION public.contar_visita(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.contar_visita(uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.mis_visitas_por_canal(p_desde date)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $function$
  WITH mias AS (
    SELECT p.id, p.titulo, v.canal, sum(v.visitas) AS visitas
      FROM public.products_services p
      JOIN public.visitas_por_canal v ON v.publicacion_id = p.id
     WHERE p.creador_id = (SELECT auth.uid()) AND p.estatus <> 'eliminado' AND v.dia >= p_desde
     GROUP BY p.id, p.titulo, v.canal
  ), por_canal AS (
    SELECT canal, sum(visitas) AS visitas FROM mias GROUP BY canal
  ), por_publicacion AS (
    SELECT id, titulo, sum(visitas) AS visitas, jsonb_object_agg(canal, visitas) AS canales
      FROM mias GROUP BY id, titulo ORDER BY sum(visitas) DESC, id LIMIT 5
  )
  SELECT jsonb_build_object(
    'canales', coalesce((SELECT jsonb_object_agg(canal, visitas) FROM por_canal), '{}'::jsonb),
    'publicaciones', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'titulo', titulo, 'canales', canales) ORDER BY visitas DESC, id)
                                 FROM por_publicacion), '[]'::jsonb));
$function$;

COMMENT ON FUNCTION public.mis_visitas_por_canal(date) IS
  'Las visitas que llegaron por enlaces con canal a las publicaciones de quien llama, desde ese dia: por canal y las cinco con mas.';

REVOKE ALL ON FUNCTION public.mis_visitas_por_canal(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mis_visitas_por_canal(date) TO authenticated;

-- Lo que tiene que quedar. Si algo no cuadra, no se aplica nada.
DO $verify$
DECLARE
  v_rol text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid = 'public.visitas_por_canal'::regclass) THEN
    RAISE EXCEPTION 'visitas: la tabla quedo sin sus reglas de lectura';
  END IF;
  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_table_privilege(v_rol, 'public.visitas_por_canal', 'INSERT, UPDATE')
       OR has_function_privilege(v_rol, 'public.contar_visita(uuid,uuid,text)', 'EXECUTE') THEN
      RAISE EXCEPTION 'visitas: permisos inesperados para %', v_rol;
    END IF;
  END LOOP;
  IF has_table_privilege('anon', 'public.visitas_por_canal', 'SELECT')
     OR has_function_privilege('anon', 'public.mis_visitas_por_canal(date)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.mis_visitas_por_canal(date)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.contar_visita(uuid,uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'visitas: los permisos no quedaron como se esperaba';
  END IF;
END
$verify$;
