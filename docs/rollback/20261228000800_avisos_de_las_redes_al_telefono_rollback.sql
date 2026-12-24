-- Reversion de 20261228000800_avisos_de_las_redes_al_telefono. Se corre a mano, como postgres.
--
-- Apaga los dos disparadores: lo que escriban los clientes por WhatsApp, Instagram y Messenger
-- entra igual a la bandeja, sin sonar en el telefono. No borra nada y no hace falta tocar la
-- web ni send-push. Para regresar tambien send-push, esto va primero. El permiso de lectura
-- de service_role se queda: send-push lo usa para el numero del icono.
--
-- Volver a aplicar la migracion los enciende otra vez.
-- Sin BEGIN/COMMIT: la transaccion la pone quien la corre. Se puede repetir.

ALTER TABLE public.conversaciones_whatsapp DISABLE TRIGGER push_on_unread_whatsapp_pgnet;
ALTER TABLE public.conversaciones_meta     DISABLE TRIGGER push_on_unread_meta_pgnet;
