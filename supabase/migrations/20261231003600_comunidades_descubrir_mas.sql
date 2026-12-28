-- Descubrir comunidades: las que siguen después de las primeras 30.
--
--   public.descubrir_mas_comunidades(p_lat, p_lng, p_desde)
--       Lo mismo que descubrir_comunidades (mismas columnas, exclusiones, radio y orden), saltando las primeras p_desde.
--       De 30 en 30, y hasta 300 saltadas.
--
-- Qué NO cambia: descubrir_comunidades, que sigue dando la primera página; ninguna fila ni otro permiso.
--
-- ORDEN: antes de la web. La web anterior no la llama; la nueva, sin ella, enseña las primeras 30 y «Ver más» dice que no
-- se pudo.
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261231003600_comunidades_descubrir_mas_rollback.sql
-- Prueba: scripts/test-comunidades-descubrir-mas-sql.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. La función no está, o es esta misma.
DO $freno$
DECLARE
  v_firma CONSTANT text := 'public.descubrir_mas_comunidades(double precision,double precision,integer)';
  v_md5 text;
BEGIN
  v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v_firma));
  IF v_md5 IS NOT NULL AND v_md5 <> '507a1d450722bd874417281a5230b613' THEN
    RAISE EXCEPTION 'FRENO: % no es la conocida (md5 %). No se aplica nada.', v_firma, v_md5;
  END IF;
END
$freno$;

CREATE OR REPLACE FUNCTION public.descubrir_mas_comunidades(
  p_lat   double precision,
  p_lng   double precision,
  p_desde integer
)
RETURNS TABLE (
  id uuid, nombre text, descripcion text,
  miembros_count integer, publicaciones_count integer,
  ultima_publicacion_at timestamp with time zone,
  distancia_m integer,
  es_privada boolean, soy_miembro boolean, mi_rol text, solicitud_pendiente boolean,
  puedo_entrar boolean,
  categoria_id text, foto_path text
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  c_pagina  CONSTANT integer := public.comunidades_limite('pagina_descubrir');
  c_radio   CONSTANT integer := public.comunidades_limite('radio_descubrir_metros');
  c_tope    CONSTANT integer := 300;
  v_viewer  uuid := (SELECT auth.uid());
  v_punto   public.geography;
BEGIN
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  -- NaN tambien cae fuera del rango.
  IF p_lat IS NULL OR p_lng IS NULL OR p_lat NOT BETWEEN -90 AND 90 OR p_lng NOT BETWEEN -180 AND 180 THEN
    RAISE EXCEPTION 'Ubicacion invalida.' USING ERRCODE = '22023';
  END IF;
  IF p_desde IS NULL OR p_desde < 0 THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;
  IF p_desde >= c_tope THEN RETURN; END IF;

  v_punto := public.ST_SetSRID(public.ST_MakePoint(round(p_lng::numeric, 3)::double precision,
                                                   round(p_lat::numeric, 3)::double precision), 4326)::public.geography;

  RETURN QUERY
  SELECT c.id, c.nombre, c.descripcion,
         c.miembros_count, c.publicaciones_count, c.ultima_publicacion_at,
         (CEIL(public.ST_Distance(c.centro, v_punto) / 500) * 500)::integer,
         c.es_privada,
         FALSE,
         NULL::text,
         EXISTS (SELECT 1 FROM public.community_join_requests r
                  WHERE r.community_id = c.id AND r.user_id = v_viewer
                    AND r.status = 'pendiente'),
         (NOT c.es_privada
          OR c.owner_id = v_viewer
          OR public.solicitud_aceptada_vigente(c.id, v_viewer)),
         c.categoria_id,
         CASE WHEN NOT c.es_privada THEN c.foto_path END
    FROM public.communities c
   WHERE c.is_hidden = FALSE
     AND c.archived_at IS NULL
     AND c.miembros_count > 0
     AND public.ST_DWithin(c.centro, v_punto, c_radio)
     AND NOT EXISTS (SELECT 1 FROM public.community_members m
                      WHERE m.community_id = c.id
                        AND m.user_id = v_viewer
                        AND m.left_at IS NULL)
     AND (c.owner_id IS NULL OR NOT public.hay_bloqueo_con(c.owner_id))
   ORDER BY c.centro OPERATOR(public.<->) v_punto, c.miembros_count DESC, c.id
   LIMIT c_pagina OFFSET p_desde;
END;
$function$;

COMMENT ON FUNCTION public.descubrir_mas_comunidades(double precision, double precision, integer) IS
  'Las comunidades cercanas que siguen a las primeras p_desde de descubrir_comunidades, con sus columnas, sus exclusiones y su orden. De 30 en 30; con p_desde de 300 o mas no da ninguna. Solo con sesion (42501).';

REVOKE ALL ON FUNCTION public.descubrir_mas_comunidades(double precision, double precision, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.descubrir_mas_comunidades(double precision, double precision, integer) TO authenticated;

DO $verifica$
DECLARE
  v_firma CONSTANT text := 'public.descubrir_mas_comunidades(double precision,double precision,integer)';
BEGIN
  -- Corre como su dueño: tiene que ser el de las tablas, que es a quien RLS no le esconde filas.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = v_firma::regprocedure AND p.prosecdef AND p.proconfig IS NOT NULL
                    AND md5(replace(p.prosrc, chr(13), '')) = '507a1d450722bd874417281a5230b613'
                    AND p.proowner = (SELECT t.relowner FROM pg_catalog.pg_class t
                                       WHERE t.oid = 'public.community_members'::regclass))
     OR has_function_privilege('anon', v_firma, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_firma, 'EXECUTE') THEN
    RAISE EXCEPTION '% no quedó como debe', v_firma;
  END IF;

  -- Una lectura de verdad, como una cuenta cualquiera. Si falla, no se aplica nada.
  PERFORM set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
  PERFORM d.id FROM public.descubrir_mas_comunidades(19.0437, -98.1987, 0) d;
  PERFORM set_config('request.jwt.claim.sub', '', true);
END
$verifica$;

NOTIFY pgrst, 'reload schema';
