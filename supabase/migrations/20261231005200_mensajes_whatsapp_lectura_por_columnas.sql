-- La app lee mensajes_whatsapp por columnas: las quince de abajo. Es la misma forma que ya tienen mensajes_meta (20261222235500)
-- y messages (20261223235900).
--
-- ORDEN CON LA WEB: DESPUES. Se aplica cuando ya este publicada la web que nombra sus columnas en el hilo de WhatsApp
-- (chat/whatsapp/[id]). Con la de antes, que pide todas con *, el hilo no cargaria.
--
-- QUE CAMBIA PARA QUIEN PROGRAMA
--   - select('*') sobre mensajes_whatsapp contesta 42501: hay que nombrar las columnas.
--   - Una columna nueva que la app lea necesita su permiso en la misma migracion que la crea:
--     GRANT SELECT (columna) ON public.mensajes_whatsapp TO authenticated;
--
-- QUE NO CAMBIA: quien ve que conversacion, escribir (ninguna sesion escribe directo), ni ninguna fila. El hilo usa el tiempo real
-- como aviso para volver a pedir, y no lee lo que trae. Las funciones de la bandeja, las tareas programadas y service_role leen
-- como antes.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231005200_mensajes_whatsapp_lectura_por_columnas_rollback.sql
-- Prueba: scripts/sql/arnes-bandeja-whatsapp/arnes.mjs

SET LOCAL lock_timeout = '5s';

-- El permiso de tabla vale para todas las columnas: mientras exista, el de cada una no cuenta.
REVOKE SELECT ON TABLE public.mensajes_whatsapp FROM authenticated;
GRANT SELECT (id, conversacion_id, negocio_id, direccion, wamid, tipo, texto, estado, error_codigo, contexto_wamid,
              enviado_por, marca_tiempo, created_at, editado_at, eliminado_at)
  ON TABLE public.mensajes_whatsapp TO authenticated;

DO $despues$
DECLARE
  v_columnas INTEGER;
BEGIN
  SELECT count(*) INTO v_columnas
    FROM information_schema.columns c
   WHERE c.table_schema = 'public' AND c.table_name = 'mensajes_whatsapp'
     AND has_column_privilege('authenticated', 'public.mensajes_whatsapp', c.column_name, 'SELECT');
  IF v_columnas <> 15 OR has_table_privilege('authenticated', 'public.mensajes_whatsapp', 'SELECT') THEN
    RAISE EXCEPTION 'mensajes_whatsapp no quedo con su lectura por columnas (%). No se aplica nada.', v_columnas;
  END IF;
  IF has_any_column_privilege('anon', 'public.mensajes_whatsapp', 'SELECT') THEN
    RAISE EXCEPTION 'anon lee mensajes_whatsapp: no es lo esperado. No se aplica nada.';
  END IF;
END
$despues$;
