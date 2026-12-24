-- Reversion de 20261222224103_avisos_de_la_campana_al_telefono. Se corre a mano, como postgres.
--
-- Apaga el disparador: los recordatorios de cita y de eventos y las ofertas vuelven a salir solo
-- en la campana. No borra ningun aviso y no hace falta tocar la app ni send-push.
--
-- Para encenderlo otra vez:
--   ALTER TABLE public.notifications ENABLE TRIGGER push_on_notification_pgnet;
-- Volver a aplicar la migracion no sirve: trae la lista de antes de 20261229000200 y dejaria
-- callados los recordatorios de eventos.
-- Sin BEGIN/COMMIT: la transaccion la pone quien la corre. Se puede repetir.

ALTER TABLE public.notifications DISABLE TRIGGER push_on_notification_pgnet;
