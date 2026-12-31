-- Reversion de 20261231007700_fotos_solo_del_almacen_propio.sql.
-- La base vuelve a aceptar cualquier direccion en las fotos de publicaciones y solicitudes. No toca ninguna fila, y la web no cambia.
-- Se corre a mano como postgres, entera; se puede repetir.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS fotos_del_almacen_propio_trg ON public.products_services;
DROP TRIGGER IF EXISTS fotos_del_almacen_propio_trg ON public.purchase_requests;
DROP FUNCTION IF EXISTS vicino_private.fotos_del_almacen_propio();

COMMIT;
