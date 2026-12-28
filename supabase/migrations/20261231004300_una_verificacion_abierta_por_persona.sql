-- Una sola solicitud de verificacion por decidir para cada persona.
--
-- Con dos dispositivos a la vez, o si la respuesta de un envio se pierde y se manda otra vez, la segunda solicitud no se crea: la
-- base contesta 23505 y la pantalla dice que ya la recibimos. Vale igual al reabrir una ya decidida mientras hay otra por decidir.
--
-- Cada envio toma un turno por persona antes de mirar: de dos que llegan juntos, el segundo ve lo que guardo el primero.
--
-- Va como disparador y no como indice unico porque el historial es de varias filas y puede haber repetidas de antes: esas se
-- quedan como estan, y se pueden cambiar y decidir.
--
-- ORDEN CON LA WEB: puede ir antes. La web anterior ensena «No se pudo guardar el documento» en ese caso, y al recargar aparece
-- la solicitud que ya habia.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231004300_una_verificacion_abierta_por_persona_rollback.sql
-- Prueba: scripts/test-una-verificacion-abierta-sql.ts

SET LOCAL lock_timeout = '5s';

-- Corre con los permisos de quien escribe: cada quien ve solo sus solicitudes, asi que nada se sabe de las de otra persona.
CREATE OR REPLACE FUNCTION vicino_guard.una_verificacion_abierta()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  -- Sin estado es lo mismo que pendiente. La que ya estaba por decidir se puede cambiar.
  IF coalesce(NEW.status::text, 'pending') <> 'pending' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF coalesce(OLD.status::text, 'pending') = 'pending' THEN
      RETURN NEW;
    END IF;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('seller_verification:' || NEW.user_id::text, 0));
  IF EXISTS (SELECT 1 FROM public.seller_verification v
              WHERE v.user_id = NEW.user_id AND v.id <> NEW.id AND coalesce(v.status::text, 'pending') = 'pending') THEN
    RAISE EXCEPTION 'Ya hay una solicitud por decidir' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION vicino_guard.una_verificacion_abierta() IS
  'Disparador BEFORE INSERT OR UPDATE OF status de seller_verification: a lo mas una solicitud por decidir para cada persona. La segunda contesta 23505.';

REVOKE ALL ON FUNCTION vicino_guard.una_verificacion_abierta() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER una_verificacion_abierta_trg
  BEFORE INSERT OR UPDATE OF status ON public.seller_verification
  FOR EACH ROW EXECUTE FUNCTION vicino_guard.una_verificacion_abierta();
