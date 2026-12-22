-- La campana avisa a quien publico una solicitud cuando recibe una oferta.
--
-- Hasta hoy request_responses no tenia ningun disparador: la persona solo se enteraba si
-- volvia a abrir su solicitud.
--
-- El aviso lleva el titulo de la propia solicitud y su id, para abrirla. Su texto no lleva
-- el nombre, el precio ni el mensaje de quien oferta.
--
--   * Uno por persona y solicitud: data guarda seller_id. Una oferta se puede quitar y
--     volver a enviar, y eso no debe llenar la campana.
--   * Entre dos cuentas bloqueadas no hay aviso.
--   * Un fallo del aviso no impide guardar la oferta: queda en el log de Postgres.
--
-- No avisa de las ofertas que ya estaban ni manda aviso al telefono.
--
-- Orden con la app: primero la app, que trae el enlace y el icono del tipo nuevo. Al reves
-- tambien funciona, pero mientras tanto tocar el aviso no abre nada.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261222190000_aviso_de_oferta_recibida_rollback.sql
-- Prueba: scripts/test-aviso-de-oferta-sql.ts

CREATE OR REPLACE FUNCTION public.notify_request_offer()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  INSERT INTO public.notifications (user_id, tipo, titulo, mensaje, data)
  SELECT pr.buyer_id, 'solicitud_oferta', 'Nueva oferta',
         'Recibiste una oferta en "' || pr.title || '"',
         jsonb_build_object('request_id', pr.id, 'seller_id', NEW.seller_id)
    FROM public.purchase_requests pr
   WHERE pr.id = NEW.request_id
     AND pr.buyer_id <> NEW.seller_id
     AND NOT EXISTS (
       SELECT 1 FROM public.user_blocks b
        WHERE (b.blocker_id = pr.buyer_id AND b.blocked_id = NEW.seller_id)
           OR (b.blocker_id = NEW.seller_id AND b.blocked_id = pr.buyer_id))
     AND NOT EXISTS (
       SELECT 1 FROM public.notifications n
        WHERE n.user_id = pr.buyer_id
          AND n.tipo = 'solicitud_oferta'
          AND n.data ->> 'request_id' = pr.id::text
          AND n.data ->> 'seller_id' = NEW.seller_id::text);
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'no se pudo avisar de la oferta id=%: % (sqlstate %)', NEW.id, SQLERRM, SQLSTATE;
  RETURN NEW;
END;
$fn$;

-- Funcion interna de disparador, nunca RPC. PostgreSQL comprueba EXECUTE al crear el
-- disparador, no en cada oferta: revocarlo no rompe las ofertas.
REVOKE EXECUTE ON FUNCTION public.notify_request_offer() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER on_request_offer_notify
  AFTER INSERT ON public.request_responses
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_request_offer();

-- VERIFY (solo lectura):
--   SELECT t.tgname, t.tgenabled, p.prosecdef,
--          has_function_privilege('authenticated', p.oid, 'EXECUTE') AS la_llama_el_cliente
--     FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
--    WHERE t.tgrelid = 'public.request_responses'::regclass AND NOT t.tgisinternal;
--   -- esperado: on_request_offer_notify, O, true, false
