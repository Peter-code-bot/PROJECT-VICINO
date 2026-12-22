-- Reversion de 20261222190000_aviso_de_oferta_recibida. Se corre a mano, como postgres.
--
-- Apaga el disparador: las ofertas se guardan como antes y dejan de avisar. Los avisos ya
-- creados se quedan y siguen abriendo su solicitud. No hace falta tocar la app.
--
-- Volver a aplicar la migracion lo enciende otra vez.
-- Sin BEGIN/COMMIT: la transaccion la pone quien la corre. Se puede repetir.

ALTER TABLE public.request_responses DISABLE TRIGGER on_request_offer_notify;
