-- Reversión de 20261231004500_redes_respuestas_automaticas.sql.
--
-- Cualquier copia de lo que salió de la cuenta, también una respuesta automática, vuelve a dejar leída la conversación si es de
-- después de lo último que escribió la persona. No toca filas. La web funciona igual sin ella.
--
-- Va antes que la de 20261231001100.
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transacción. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $antes$
DECLARE
  v     RECORD;
  v_md5 TEXT;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.whatsapp_ingerir_mensaje(uuid,uuid,jsonb,jsonb,boolean)', '225f52679f7fe28d77b2f6ecea8cacdc', '1fb21b1facd57cf6c996736063357940'),
      ('public.meta_ingerir_evento(text,text,jsonb)',                    '035acc34b44496899d0752e21a2b6f12', '88331757f96bb7a8ed162a069d134ae5')
    ) t(funcion, anterior, de_la_migracion)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS DISTINCT FROM v.anterior AND v_md5 IS DISTINCT FROM v.de_la_migracion THEN
      RAISE EXCEPTION 'El cuerpo vivo de % no es el que dejó la migración (md5 %). No se revierte nada.', v.funcion, coalesce(v_md5, 'no está');
    END IF;
  END LOOP;
END
$antes$;

DO $cambio$
DECLARE
  v RECORD;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.whatsapp_ingerir_mensaje(uuid,uuid,jsonb,jsonb,boolean)', '225f52679f7fe28d77b2f6ecea8cacdc',
       'AND v_momento > ultimo_entrante_at + interval ''15 seconds'' THEN 0',
       'AND v_momento > ultimo_entrante_at THEN 0',
       'desde su telefono, ya lo leyo; en los primeros 15 segundos puede ser una respuesta automatica, y no cuenta. Un retiro no',
       'desde su telefono, ya lo leyo. Un retiro no'),
      ('public.meta_ingerir_evento(text,text,jsonb)', '035acc34b44496899d0752e21a2b6f12',
       'AND no_leidos > 0 AND v_momento > ultimo_entrante_at + interval ''15 seconds'';',
       'AND no_leidos > 0 AND v_momento > ultimo_entrante_at;',
       'de lo ultimo que le escribieron: ya lo leyo, salvo en los primeros 15 segundos, que puede ser una respuesta automatica.',
       'de lo ultimo que le escribieron: ya lo leyo.')
    ) t(funcion, anterior, regla_nueva, regla, nota_nueva, nota)
  LOOP
    EXECUTE replace(replace(pg_get_functiondef(v.funcion::regprocedure), v.regla_nueva, v.regla), v.nota_nueva, v.nota);
    IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = v.funcion::regprocedure) IS DISTINCT FROM v.anterior THEN
      RAISE EXCEPTION '%: no regresó a como estaba', v.funcion;
    END IF;
  END LOOP;
END
$cambio$;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231004500';

COMMIT;