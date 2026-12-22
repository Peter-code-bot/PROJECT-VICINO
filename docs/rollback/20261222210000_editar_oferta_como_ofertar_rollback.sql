-- Reversion de 20261222210000_editar_oferta_como_ofertar. Se corre a mano, como postgres.
--
-- Devuelve request_responses_update a la regla que tenia produccion el 22-dic-2026: para
-- editar una oferta basta con que sea tuya y tu cuenta no este suspendida. No hace falta
-- tocar la app.
--
-- Su fila del libro de migraciones se queda. Para volver a cerrarla, corre otra vez la
-- migracion: se puede repetir.
-- Sin BEGIN/COMMIT: la transaccion la pone quien la corre. Se puede repetir.

ALTER POLICY request_responses_update ON public.request_responses
  WITH CHECK (
    seller_id = auth.uid()
    AND NOT (SELECT vicino_guard.cuenta_suspendida())
  );
