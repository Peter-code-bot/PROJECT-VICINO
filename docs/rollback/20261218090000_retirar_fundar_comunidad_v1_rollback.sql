-- ===========================================================================
-- Reversion de 20261218090000_retirar_fundar_comunidad_v1.sql
--
-- Devuelve a authenticated el permiso de ejecutar la firma vieja
--   public.fundar_comunidad(text, double precision, double precision, text)
-- y su comentario anterior a grandes rasgos. No borra ni cambia datos.
--
-- Se aplica a mano y entera: el BEGIN y el COMMIT la hacen una sola
-- transaccion. Se puede correr dos veces.
-- ===========================================================================
BEGIN;

SET LOCAL lock_timeout = '5s';

GRANT EXECUTE ON FUNCTION public.fundar_comunidad(text, double precision, double precision, text)
  TO authenticated;

COMMENT ON FUNCTION public.fundar_comunidad(text, double precision, double precision, text) IS
  'Firma de cuatro argumentos conservada para compatibilidad; la web usa fundar_comunidad_v2.';

NOTIFY pgrst, 'reload schema';

COMMIT;
