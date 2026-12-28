-- Reversión de 20261228000000_redes_del_vendedor.sql.
--
-- Antes hay que publicar una web que no conecte redes ni use la llave de cada tienda, y revertir 20261228001000 si está
-- aplicada: lo que recibe los avisos de Meta lee columnas que aquí se quitan. Si falta, esto se detiene sin quitar nada.
-- También se detiene con 20261231000600, 20261231000700 o 20261231001300 puestas: van antes.
--
-- Recién aplicada no se pierde nada: las tres tablas nacen vacías. Con tiendas ya conectadas se pierden, y no se recuperan:
--   - la llave de cada una. Hay que volver a conectarla, y el permiso que dio en Meta sigue vivo hasta que lo quite allá;
--   - la lista del piloto y los viajes a medias;
--   - cuáles canales conectó la tienda y cómo iban. Quedan como si los hubiera conectado el equipo: conviene copiar antes
--     los que tengan origen 'vendedor', y pausarlos o quitarlos, porque la llave de VICINO quizá no les sirva.
-- Los canales, sus conversaciones y sus mensajes se quedan.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transacción. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $antes$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
              WHERE p.oid = to_regprocedure('public.meta_ingerir_evento(text,text,jsonb)') AND p.prosrc LIKE '%conectada_at%') THEN
    RAISE EXCEPTION 'Antes va la reversión de 20261228001000_redes_soltar_una_cuenta.';
  END IF;
  -- Con ella, lo que recibe los avisos de WhatsApp también lee lo que aquí se quita.
  IF to_regprocedure('public.whatsapp_ingerir_cuenta(jsonb,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'Antes va la reversión de 20261231000600_redes_whatsapp_al_dia.';
  END IF;
  IF to_regclass('redes_privadas.ajustes') IS NOT NULL THEN
    RAISE EXCEPTION 'Antes va la reversión de 20261231000700_redes_abrir_a_todos.';
  END IF;
  IF to_regprocedure('public.habilitar_redes_de_vendedor(uuid,uuid,boolean)') IS NOT NULL THEN
    RAISE EXCEPTION 'Antes va la reversión de 20261231001300_lista_de_tiendas_con_clave.';
  END IF;
END
$antes$;

DO $cron$
BEGIN
  IF to_regprocedure('cron.unschedule(text)') IS NOT NULL AND to_regclass('cron.job') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'vencer-conexiones-de-red') THEN
      PERFORM cron.unschedule('vencer-conexiones-de-red');
    END IF;
  END IF;
END
$cron$;

DROP FUNCTION IF EXISTS public.puedo_conectar_redes();
DROP FUNCTION IF EXISTS public.habilitar_redes_de_vendedor(uuid, boolean);
DROP FUNCTION IF EXISTS public.ver_conexion_de_red(text);
DROP FUNCTION IF EXISTS public.desconectar_mi_red(text, uuid);
DROP FUNCTION IF EXISTS public.empezar_conexion_de_red(uuid, text, text, text, text);
DROP FUNCTION IF EXISTS public.abrir_conexion_de_red(text, text, text);
DROP FUNCTION IF EXISTS public.recibir_vuelta_de_red(text, text);
DROP FUNCTION IF EXISTS public.guardar_llave_de_red(uuid, uuid, text, text[], jsonb, text, text, text, timestamptz);
DROP FUNCTION IF EXISTS public.fallar_conexion_de_red(uuid, text);
DROP FUNCTION IF EXISTS public.cancelar_conexion_de_red(text);
DROP FUNCTION IF EXISTS public.terminar_conexion_de_red(uuid, text, text);
DROP FUNCTION IF EXISTS public.leer_llave_de_red(text, uuid, uuid);
DROP FUNCTION IF EXISTS public.llaves_de_red_por_revisar(integer);
DROP FUNCTION IF EXISTS public.anotar_conexion_de_red(uuid, text);
DROP FUNCTION IF EXISTS public.recifrar_llave_de_red(uuid, text, text);
DROP FUNCTION IF EXISTS public.otra_tienda_usa_la_cuenta_de_whatsapp(text, uuid);
DROP FUNCTION IF EXISTS public.vencer_conexiones_de_red();

DROP FUNCTION IF EXISTS redes_privadas.exigir_que_pueda_conectar(uuid);
DROP FUNCTION IF EXISTS redes_privadas.en_el_piloto(uuid);
DROP FUNCTION IF EXISTS redes_privadas.tienda(uuid);
DROP TABLE IF EXISTS redes_privadas.llaves;
DROP TABLE IF EXISTS redes_privadas.intentos;
DROP TABLE IF EXISTS redes_privadas.habilitados;
-- Sin CASCADE: si alguien puso algo más en el esquema, esto falla y no se pierde.
DROP SCHEMA IF EXISTS redes_privadas;

ALTER TABLE public.canales_whatsapp
  DROP COLUMN IF EXISTS origen,
  DROP COLUMN IF EXISTS conexion,
  DROP COLUMN IF EXISTS conexion_at,
  DROP COLUMN IF EXISTS convive_con_telefono;
ALTER TABLE public.canales_meta
  DROP COLUMN IF EXISTS origen,
  DROP COLUMN IF EXISTS conexion,
  DROP COLUMN IF EXISTS conexion_at,
  DROP COLUMN IF EXISTS conectada_at;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261228000000';

NOTIFY pgrst, 'reload schema';

COMMIT;
