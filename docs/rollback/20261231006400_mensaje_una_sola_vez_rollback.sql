-- Reversión de 20261231006400_mensaje_una_sola_vez.sql.
--
-- Los mensajes normales vuelven a guardarse sin clave. La web que la manda sigue funcionando: si le falta el permiso, manda el
-- mensaje sin ella. Los mensajes ya guardados se quedan como están, con su clave.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transacción. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

REVOKE INSERT (clave_idempotencia) ON public.messages FROM authenticated;

ALTER POLICY "Participants can send messages" ON public.messages WITH CHECK (
  (SELECT auth.uid()) = autor_id
  AND NOT vicino_guard.cuenta_suspendida()
  AND EXISTS (SELECT 1 FROM public.chats c WHERE c.id = messages.chat_id
    AND ((SELECT auth.uid()) = c.comprador_id OR (SELECT auth.uid()) = c.vendedor_id))
  AND clave_idempotencia IS NULL
  AND message_type = 'user_text' AND sale_confirmation_id IS NULL
  AND intent_status IS NULL AND intent_snapshot IS NULL
);

COMMENT ON COLUMN public.messages.clave_idempotencia IS
  'Clave generada por el servidor al pintar la ficha para que repetir la misma operacion (F5, atras, reintento, doble toque) no duplique el mensaje. Unica por autor. NULL en mensajes normales. Solo la escribe iniciar_conversacion: la policy de INSERT la rechaza desde el cliente.';

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231006400';

NOTIFY pgrst, 'reload schema';

COMMIT;
