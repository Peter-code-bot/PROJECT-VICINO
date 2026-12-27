-- Respuestas que fallaron: la base guarda cada hora lo que pg_net borra a las 6 horas.
--
-- Que un aviso al teléfono o un correo no salió solo se sabe por net._http_response. La alarma que la lee
-- (.github/workflows/fallos-silenciosos.yml) corre cuando GitHub puede, y entre dos corridas pueden pasar más de 6 horas.
--
--   vigilancia_privada.respuestas_por_hora (nueva)
--       De cada hora, cuántas respuestas hubo y las que fallaron, agrupadas. Son 168 renglones, uno por hora de la
--       semana, y a la semana se escribe encima: no crece ni hay que limpiarla. La columna headers no se lee nunca,
--       porque lleva la autorización.
--   vigilancia_privada.guardar_respuestas_que_fallaron() (nueva)
--       Guarda las horas completas que faltan, desde donde se quedó. Si no puede leer net._http_response, lo anota en vez
--       de tronar, y la siguiente vez retoma esa hora.
--   vicino-guardar-respuestas-que-fallaron (tarea nueva)
--       La corre cada hora, al minuto 13.
--
-- Permisos: esquema privado, sin acceso para PUBLIC, anon, authenticated ni service_role. Solo entra el dueño: así corren
-- pg_cron y scripts/check-fallos-silenciosos.mjs.
--
-- ORDEN: primero esta migración y luego el guion de la alarma. Si el guion sale antes, avisa que falta la tabla y sigue
-- leyendo lo que pg_net conserva. La web y las apps no usan nada de esto.
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261231001200_respuestas_que_fallaron_rollback.sql
-- Prueba: scripts/test-respuestas-que-fallaron-sql.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. La función no existe todavía o es la de este archivo, y están pg_net y pg_cron.
DO $freno$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('vigilancia_privada.guardar_respuestas_que_fallaron()'));
BEGIN
  IF v_md5 <> 'ef1f4461db5424e617cf81ed428271a5' THEN
    RAISE EXCEPTION 'FRENO: guardar_respuestas_que_fallaron no es la conocida (md5 %). No se aplica nada.', v_md5;
  END IF;
  IF to_regclass('net._http_response') IS NULL OR to_regprocedure('cron.schedule(text,text,text)') IS NULL THEN
    RAISE EXCEPTION 'FRENO: falta pg_net o pg_cron. No se aplica nada.';
  END IF;
END
$freno$;

CREATE SCHEMA IF NOT EXISTS vigilancia_privada;
REVOKE ALL ON SCHEMA vigilancia_privada FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS vigilancia_privada.respuestas_por_hora (
  hora_de_la_semana smallint PRIMARY KEY CHECK (hora_de_la_semana BETWEEN 0 AND 167),
  desde             timestamptz NOT NULL,
  hasta             timestamptz NOT NULL,
  respuestas        integer,
  fallas            jsonb NOT NULL,
  tropiezo          text,
  CHECK ((respuestas IS NULL) = (tropiezo IS NOT NULL))
);
ALTER TABLE vigilancia_privada.respuestas_por_hora ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE vigilancia_privada.respuestas_por_hora FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON TABLE vigilancia_privada.respuestas_por_hora IS
  'Lo que contestaron las llamadas de pg_net, hora por hora, durante una semana. La escribe guardar_respuestas_que_fallaron() y la lee scripts/check-fallos-silenciosos.mjs.';
COMMENT ON COLUMN vigilancia_privada.respuestas_por_hora.fallas IS
  'Las 100 fallas distintas que más se repitieron: status_code, timed_out, error_msg, cuerpo (sus primeros 160 caracteres), cuantas, primera y ultima. Los textos son los de la última.';
COMMENT ON COLUMN vigilancia_privada.respuestas_por_hora.tropiezo IS
  'Por qué no se pudo leer net._http_response. Con algo aquí, esa hora está sin mirar y la siguiente vez se retoma.';

CREATE OR REPLACE FUNCTION vigilancia_privada.guardar_respuestas_que_fallaron()
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $fn$
DECLARE
  -- Los ids, las horas y los milisegundos cambian cada vez que se repite la misma falla. Es la regla de sinLoQueCambia
  -- (scripts/lib/avisos.mjs): si aquí se juntaran dos que allá son distintas, la alarma vería solo una.
  c_cambia     CONSTANT text := '[a-z0-9_:.-]*[0-9][a-z0-9_:.-]*';
  -- La última hora completa. Los 5 minutos son porque una respuesta puede aparecer después de la hora que lleva: cada
  -- llamada espera hasta 30 segundos.
  c_fin        CONSTANT timestamptz := date_trunc('hour', now() - interval '5 minutes', 'UTC');
  -- Desde donde se quedó. La primera vez, o si estuvo parada más tiempo, desde lo más viejo que pg_net conserva.
  v_desde      timestamptz := greatest(now() - interval '6 hours',
                 (SELECT max(g.hasta) FROM vigilancia_privada.respuestas_por_hora g WHERE g.tropiezo IS NULL));
  v_hasta      timestamptz;
  v_respuestas integer;
  v_fallas     jsonb;
  v_tropiezo   text;
BEGIN
  WHILE v_desde < c_fin AND v_tropiezo IS NULL LOOP
    v_hasta := date_trunc('hour', v_desde, 'UTC') + interval '1 hour';
    BEGIN
      v_respuestas := (SELECT count(*) FROM net._http_response r WHERE r.created >= v_desde AND r.created < v_hasta);
      v_fallas := (SELECT coalesce(jsonb_agg(f ORDER BY f.ultima DESC), '[]') FROM (
        SELECT r.status_code, r.timed_out,
               (array_agg(r.error_msg ORDER BY r.created DESC))[1] AS error_msg,
               (array_agg(c.cuerpo ORDER BY r.created DESC))[1] AS cuerpo,
               count(*) AS cuantas, min(r.created) AS primera, max(r.created) AS ultima
          FROM net._http_response r
         CROSS JOIN LATERAL (SELECT left(coalesce(r.content, ''), 160)) c(cuerpo)
         WHERE r.created >= v_desde AND r.created < v_hasta
           AND (r.status_code IS NULL OR r.status_code NOT BETWEEN 200 AND 299 OR r.timed_out OR r.error_msg IS NOT NULL)
         GROUP BY r.status_code, r.timed_out, regexp_replace(lower(r.error_msg), c_cambia, '#', 'g'),
                  regexp_replace(lower(c.cuerpo), c_cambia, '#', 'g')
         ORDER BY count(*) DESC
         LIMIT 100) f);
    EXCEPTION WHEN OTHERS THEN
      v_respuestas := NULL;
      v_fallas := '[]';
      v_tropiezo := SQLSTATE || ' ' || left(SQLERRM, 200);
    END;
    INSERT INTO vigilancia_privada.respuestas_por_hora (hora_de_la_semana, desde, hasta, respuestas, fallas, tropiezo)
    VALUES (extract(epoch FROM v_hasta)::bigint / 3600 % 168, v_desde, v_hasta, v_respuestas, v_fallas, v_tropiezo)
    ON CONFLICT (hora_de_la_semana) DO UPDATE
      SET desde = excluded.desde, hasta = excluded.hasta, respuestas = excluded.respuestas,
          fallas = excluded.fallas, tropiezo = excluded.tropiezo;
    v_desde := v_hasta;
  END LOOP;
END
$fn$;

COMMENT ON FUNCTION vigilancia_privada.guardar_respuestas_que_fallaron() IS
  'Guarda en respuestas_por_hora las horas completas que faltan: cuántas respuestas hubo en net._http_response y cuáles fallaron. La corre pg_cron cada hora; correrla de más no cambia nada.';

REVOKE ALL ON FUNCTION vigilancia_privada.guardar_respuestas_que_fallaron() FROM PUBLIC, anon, authenticated, service_role;

SELECT cron.schedule('vicino-guardar-respuestas-que-fallaron', '13 * * * *',
  'SELECT vigilancia_privada.guardar_respuestas_que_fallaron()');

-- Guarda de una vez lo que pg_net tiene ahora. Abajo se comprueba que se dejó leer.
SELECT vigilancia_privada.guardar_respuestas_que_fallaron();

DO $verifica$
DECLARE
  c_tabla    CONSTANT text := 'vigilancia_privada.respuestas_por_hora';
  c_funcion  CONSTANT text := 'vigilancia_privada.guardar_respuestas_que_fallaron()';
  v_rol      text;
  v_tropiezo text;
BEGIN
  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_schema_privilege(v_rol, 'vigilancia_privada', 'USAGE, CREATE')
       OR has_table_privilege(v_rol, c_tabla, 'SELECT, INSERT, UPDATE')
       OR has_function_privilege(v_rol, c_funcion, 'EXECUTE') THEN
      RAISE EXCEPTION '% alcanza vigilancia_privada', v_rol;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = c_funcion::regprocedure AND NOT p.prosecdef AND p.proconfig = ARRAY['search_path=""']
                    AND md5(replace(p.prosrc, chr(13), '')) = 'ef1f4461db5424e617cf81ed428271a5') THEN
    RAISE EXCEPTION 'guardar_respuestas_que_fallaron no quedó como debe';
  END IF;
  IF (SELECT count(*) FROM cron.job j
       WHERE j.jobname = 'vicino-guardar-respuestas-que-fallaron' AND j.schedule = '13 * * * *'
         AND j.command = 'SELECT vigilancia_privada.guardar_respuestas_que_fallaron()') <> 1 THEN
    RAISE EXCEPTION 'la tarea vicino-guardar-respuestas-que-fallaron no quedó programada una sola vez';
  END IF;
  SELECT g.tropiezo INTO v_tropiezo FROM vigilancia_privada.respuestas_por_hora g ORDER BY g.hasta DESC LIMIT 1;
  IF NOT FOUND OR v_tropiezo IS NOT NULL THEN
    RAISE EXCEPTION 'net._http_response no se dejó leer: %', coalesce(v_tropiezo, 'no se guardó ninguna hora');
  END IF;
END
$verifica$;
