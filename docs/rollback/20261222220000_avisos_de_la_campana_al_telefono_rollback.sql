-- Reversion de 20261222220000_avisos_de_la_campana_al_telefono. Se corre a mano, como postgres.
--
-- Apaga el disparador: los recordatorios de cita y las ofertas vuelven a salir solo en la
-- campana. No borra ningun aviso y no hace falta tocar la app ni send-push.
--
-- Volver a aplicar la migracion lo enciende otra vez.
-- Sin BEGIN/COMMIT: la transaccion la pone quien la corre. Se puede repetir.

ALTER TABLE public.notifications DISABLE TRIGGER push_on_notification_pgnet;
