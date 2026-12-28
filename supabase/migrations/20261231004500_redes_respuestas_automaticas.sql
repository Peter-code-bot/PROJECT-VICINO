-- Una respuesta automatica no deja leida una conversacion que nadie vio.
--
-- Lo que la tienda contesta desde su telefono, o desde Instagram o Facebook, llega como copia y deja la conversacion en cero
-- sin leer. Los saludos y las respuestas automaticas llegan por el mismo camino, y Meta no documenta nada en el aviso que diga
-- si contesto una persona:
--   https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/smb_message_echoes
--   https://developers.facebook.com/docs/messenger-platform/reference/webhook-events/message-echoes
--
-- Se decide por la hora de Meta: una copia de los primeros 15 segundos despues de lo ultimo que escribio la persona se guarda y
-- se ve igual, pero no cuenta como leida. Una posterior, si. Quien conteste a mano asi de rapido la deja sin leer hasta que
-- vuelva a contestar o la abra en VICINO: de los dos errores, es el que no pierde a un cliente.
--
-- Cambian por dentro dos funciones, una linea y su comentario en cada una, con la misma firma y los mismos permisos:
-- whatsapp_ingerir_mensaje y meta_ingerir_evento. Ninguna fila cambia al aplicarla.
--
-- ORDEN CON LA WEB: ninguno. La web lee no_leidos igual que antes.
-- Va despues de 20261231001100. Con esta puesta, aquella ya no se repite.
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede aplicar dos veces.
-- Reversion: docs/rollback/20261231004500_redes_respuestas_automaticas_rollback.sql. Va antes que la de 20261231001100.
-- Prueba: scripts/test-respuestas-automaticas-sql.ts.

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     RECORD;
  v_md5 TEXT;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.whatsapp_ingerir_mensaje(uuid,uuid,jsonb,jsonb,boolean)', '225f52679f7fe28d77b2f6ecea8cacdc', '1fb21b1facd57cf6c996736063357940'),
      ('public.meta_ingerir_evento(text,text,jsonb)',                    '035acc34b44496899d0752e21a2b6f12', '88331757f96bb7a8ed162a069d134ae5')
    ) t(funcion, vigente, nueva)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS DISTINCT FROM v.vigente AND v_md5 IS DISTINCT FROM v.nueva THEN
      RAISE EXCEPTION 'redes: el cuerpo vivo de % no es el revisado (md5 %). No se aplica nada.', v.funcion, coalesce(v_md5, 'no esta');
    END IF;
  END LOOP;
END
$freno$;

-- Repetirlo no hace nada: las lineas de antes ya no estan.
DO $cambio$
DECLARE
  v RECORD;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.whatsapp_ingerir_mensaje(uuid,uuid,jsonb,jsonb,boolean)',
       'AND v_momento > ultimo_entrante_at THEN 0',
       'AND v_momento > ultimo_entrante_at + interval ''15 seconds'' THEN 0',
       'desde su telefono, ya lo leyo. Un retiro no',
       'desde su telefono, ya lo leyo; en los primeros 15 segundos puede ser una respuesta automatica, y no cuenta. Un retiro no'),
      ('public.meta_ingerir_evento(text,text,jsonb)',
       'AND no_leidos > 0 AND v_momento > ultimo_entrante_at;',
       'AND no_leidos > 0 AND v_momento > ultimo_entrante_at + interval ''15 seconds'';',
       'de lo ultimo que le escribieron: ya lo leyo.',
       'de lo ultimo que le escribieron: ya lo leyo, salvo en los primeros 15 segundos, que puede ser una respuesta automatica.')
    ) t(funcion, regla, regla_nueva, nota, nota_nueva)
  LOOP
    EXECUTE replace(replace(pg_get_functiondef(v.funcion::regprocedure), v.regla, v.regla_nueva), v.nota, v.nota_nueva);
  END LOOP;
END
$cambio$;

-- Lo que tiene que quedar. Si algo no cuadra, no se aplica nada.
DO $verify$
DECLARE
  v     RECORD;
  v_rol TEXT;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.whatsapp_ingerir_mensaje(uuid,uuid,jsonb,jsonb,boolean)', '1fb21b1facd57cf6c996736063357940'),
      ('public.meta_ingerir_evento(text,text,jsonb)',                    '88331757f96bb7a8ed162a069d134ae5')
    ) t(funcion, cuerpo)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = to_regprocedure(v.funcion) AND NOT p.prosecdef
                      AND md5(replace(p.prosrc, chr(13), '')) = v.cuerpo AND p.proconfig @> ARRAY['search_path=""']) THEN
      RAISE EXCEPTION '%: no quedo como se esperaba', v.funcion;
    END IF;
    -- Solo la llama su webhook, que comprueba la firma de Meta.
    FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_function_privilege(v_rol, v.funcion, 'EXECUTE') THEN
        RAISE EXCEPTION '%: permisos inesperados para %', v.funcion, v_rol;
      END IF;
    END LOOP;
  END LOOP;
END
$verify$;