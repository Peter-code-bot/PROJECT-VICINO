-- Retira dos funciones heredadas que nadie usa: confirm_sale y cancel_sale.
--
-- Por que: public.confirm_sale(uuid) y public.cancel_sale(uuid, text) se
-- crearon en la base hacia junio de 2026, fuera de las migraciones del repo, y
-- la app nunca las adopto: confirma una venta con confirmar_venta y la cancela
-- con la actualizacion acotada de sale_confirmations. No las llama el codigo,
-- ni otra funcion, ni un disparador, ni una vista, ni una politica, ni un job
-- de pg_cron (revisado el 6-dic-2026). Quitarlas deja un solo camino para
-- confirmar y cancelar una venta: el que la app usa y prueba.
--
-- Que hace: DROP FUNCTION con las firmas exactas y sin CASCADE, para que la
-- migracion falle en vez de llevarse algo que dependiera de ellas. Antes
-- comprueba que ningun cuerpo de funcion las nombre (pg_depend no registra esas
-- llamadas) y al final verifica que no quede ninguna con esos nombres en
-- public. No toca tablas ni filas.
--
-- Reversion: docs/rollback/20261206231500_retirar_confirm_sale_y_cancel_sale_rollback.sql
-- (las vuelve a crear tal como estaban, con los mismos permisos). Idempotente.

SET LOCAL lock_timeout = '5s';

DO $guarda$
DECLARE
  v_quien text;
BEGIN
  SELECT string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text)
    INTO v_quien
  FROM pg_catalog.pg_proc p
  WHERE p.prosrc ~ '\m(confirm_sale|cancel_sale)\M'
    AND p.oid <> ALL (ARRAY[
      coalesce(to_regprocedure('public.confirm_sale(uuid)')::oid, 0::oid),
      coalesce(to_regprocedure('public.cancel_sale(uuid, text)')::oid, 0::oid)
    ]);
  IF v_quien IS NOT NULL THEN
    RAISE EXCEPTION 'estas funciones nombran a confirm_sale o cancel_sale: %', v_quien
      USING HINT = 'Revisarlas antes de retirar las dos funciones heredadas.';
  END IF;
END
$guarda$;

DROP FUNCTION IF EXISTS public.confirm_sale(uuid);
DROP FUNCTION IF EXISTS public.cancel_sale(uuid, text);

DO $verifica$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN ('confirm_sale', 'cancel_sale')
  ) THEN
    RAISE EXCEPTION 'sigue habiendo una funcion confirm_sale o cancel_sale en public';
  END IF;
END
$verifica$;
