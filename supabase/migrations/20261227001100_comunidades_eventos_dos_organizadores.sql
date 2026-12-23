-- Editar un evento entre dos: quien guarda dice cómo estaba el evento cuando abrió el formulario.
--
-- editar_evento_comunidad_v2 pide lo mismo que editar_evento_comunidad y un dato más, p_abierto: los diez datos del
-- formulario como se leyeron al abrirlo. Si el evento ya no está así, no guarda nada y contesta PT409; quien edita
-- decide si ve los cambios o guarda lo suyo, esta vez diciendo cómo está ahora.
--
--   - Que alguien se apunte no cuenta como cambio: no toca ninguno de esos diez datos.
--   - Si lo que se manda es igual a lo que ya hay, no choca: es el reintento de un guardado que no alcanzó a contestar.
--   - p_abierto es opcional: sin él guarda sin comparar.
--   - Quién puede editar, qué se revisa y a quién se avisa lo sigue decidiendo editar_evento_comunidad, que no cambia
--     y es la que guarda. La web de hoy la sigue llamando igual.
--
-- FRENO. Parte del cuerpo de 20261223190000. Si el vivo es otro, se detiene sin aplicar nada: hay que revisar que
-- siga tomando la llave comunidad:mando y guardando los mismos datos. Se puede aplicar dos veces.
--
-- SE APLICA ANTES DE PUBLICAR LA WEB QUE LA USA; mientras no esté, esa web guarda con la de siempre.
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261227001100_comunidades_eventos_dos_organizadores_rollback.sql.
-- Prueba: scripts/test-comunidades-eventos-dos-organizadores-sql.ts.

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  c_funcion CONSTANT text := 'public.editar_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer)';
  v_md5     text;
BEGIN
  v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(c_funcion));
  IF v_md5 IS DISTINCT FROM '17c0c6128781aa41430ab058a3e0e608' THEN
    RAISE EXCEPTION 'eventos: el cuerpo vivo de % no es el revisado (md5 %). No se aplica nada.', c_funcion, v_md5;
  END IF;
END
$freno$;

CREATE OR REPLACE FUNCTION public.editar_evento_comunidad_v2(
  p_event_id        uuid,
  p_titulo          text,
  p_inicia_at       timestamptz,
  p_lugar_nombre    text,
  p_descripcion     text             DEFAULT '',
  p_termina_at      timestamptz      DEFAULT NULL,
  p_lugar_direccion text             DEFAULT NULL,
  p_lugar_lat       double precision DEFAULT NULL,
  p_lugar_lng       double precision DEFAULT NULL,
  p_foto_path       text             DEFAULT NULL,
  p_cupo            integer          DEFAULT NULL,
  p_abierto         jsonb            DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $editar$
BEGIN
  IF p_abierto IS NOT NULL THEN
    -- La llave con la que se edita, se cancela y se modera, y que editar_evento_comunidad vuelve a pedir: desde aquí
    -- hasta guardar, nadie más cambia el evento. Va sola para que la lectura de abajo empiece con la llave ya tomada.
    PERFORM pg_advisory_xact_lock(hashtextextended('comunidad:mando:' || d.community_id::text, 0))
       FROM public.detalle_evento(p_event_id) d
      WHERE d.soy_mando;

    -- Uno cancelado, retirado o que quien llama no administra no entra aquí: lo contesta editar_evento_comunidad.
    IF EXISTS (
      SELECT 1
        FROM public.detalle_evento(p_event_id) d
       CROSS JOIN jsonb_to_record(p_abierto) AS a(
               titulo text, descripcion text, inicia_at timestamptz, termina_at timestamptz, lugar_nombre text,
               lugar_direccion text, lugar_lat double precision, lugar_lng double precision, foto_path text, cupo integer)
       WHERE d.soy_mando AND d.cancelado_at IS NULL
         -- Ya no está como se abrió...
         AND (d.titulo, d.descripcion, d.inicia_at, d.termina_at, d.lugar_nombre, d.lugar_direccion, d.lugar_lat,
              d.lugar_lng, d.foto_path, d.cupo)
             IS DISTINCT FROM
             (a.titulo, a.descripcion, a.inicia_at, a.termina_at, a.lugar_nombre, a.lugar_direccion, a.lugar_lat,
              a.lugar_lng, a.foto_path, a.cupo)
         -- ...ni como quedaría al guardar (con el recorte de editar_evento_comunidad).
         AND (d.titulo, d.descripcion, d.inicia_at, d.termina_at, d.lugar_nombre, d.lugar_direccion, d.lugar_lat,
              d.lugar_lng, d.foto_path, d.cupo)
             IS DISTINCT FROM
             (btrim(p_titulo), btrim(coalesce(p_descripcion, '')), p_inicia_at, p_termina_at, btrim(p_lugar_nombre),
              nullif(btrim(p_lugar_direccion), ''), p_lugar_lat, p_lugar_lng, p_foto_path, p_cupo)
    ) THEN
      RAISE EXCEPTION 'Alguien mas cambio este evento mientras lo editabas.' USING ERRCODE = 'PT409';
    END IF;
  END IF;

  RETURN public.editar_evento_comunidad(p_event_id, p_titulo, p_inicia_at, p_lugar_nombre, p_descripcion, p_termina_at,
    p_lugar_direccion, p_lugar_lat, p_lugar_lng, p_foto_path, p_cupo);
END
$editar$;

COMMENT ON FUNCTION public.editar_evento_comunidad_v2(uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer, jsonb) IS
  'editar_evento_comunidad, pero si se manda p_abierto (los diez datos del formulario como se leyeron al abrirlo) y el evento ya no está así, no guarda y contesta PT409.';

REVOKE ALL ON FUNCTION public.editar_evento_comunidad_v2(uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.editar_evento_comunidad_v2(uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer, jsonb) TO authenticated;

DO $verifica$
DECLARE
  c_funcion CONSTANT text := 'public.editar_evento_comunidad_v2(uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer, jsonb)';
BEGIN
  IF has_function_privilege('anon', c_funcion, 'EXECUTE') OR NOT has_function_privilege('authenticated', c_funcion, 'EXECUTE') THEN
    RAISE EXCEPTION 'eventos: permisos inesperados en %', c_funcion;
  END IF;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
