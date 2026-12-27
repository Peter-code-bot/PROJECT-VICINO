-- Reversión de 20261231001200_respuestas_que_fallaron.sql.
-- Apaga la tarea y quita la función, la tabla y el esquema. Se pierde la semana guardada: son solo copias de lo que
-- contestaron las llamadas.
-- Mientras esté el guion de la alarma que la lee, avisará que falta la tabla y verá solo lo que pg_net conserva, 6 horas.
-- Se corre entera, a mano, como postgres. Se puede correr dos veces.

BEGIN;
SET LOCAL lock_timeout = '5s';

SELECT cron.unschedule(j.jobname) FROM cron.job j WHERE j.jobname = 'vicino-guardar-respuestas-que-fallaron';

DROP FUNCTION IF EXISTS vigilancia_privada.guardar_respuestas_que_fallaron();
DROP TABLE IF EXISTS vigilancia_privada.respuestas_por_hora;
-- Sin CASCADE: si alguien puso algo más en el esquema, esto falla y no se pierde.
DROP SCHEMA IF EXISTS vigilancia_privada;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231001200';

COMMIT;
