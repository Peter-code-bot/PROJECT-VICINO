-- Una sola solicitud de verificacion por decidir para cada persona.
--
-- Con dos dispositivos a la vez, o si la respuesta de un envio se pierde y se manda otra vez, la segunda solicitud no se crea: la
-- base contesta 23505 y la pantalla dice que ya la recibimos. Vale igual al reabrir una ya decidida mientras hay otra mas nueva por
-- decidir. La mas nueva, que es la que ensena la pantalla, se puede volver a mandar siempre.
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
  -- Una nueva no entra si hay cualquier otra por decidir. Una que ya estaba, solo si la otra es mas nueva: el mismo orden con el que
  -- la pantalla y el analisis eligen la suya.
  IF EXISTS (SELECT 1 FROM public.seller_verification v
              WHERE v.user_id = NEW.user_id AND v.id <> NEW.id AND coalesce(v.status::text, 'pending') = 'pending'
                AND (TG_OP = 'INSERT' OR (coalesce(v.created_at, 'infinity'), v.id) > (coalesce(NEW.created_at, 'infinity'), NEW.id))) THEN
    RAISE EXCEPTION 'Ya hay una solicitud por decidir' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION vicino_guard.una_verificacion_abierta() IS
  'Disparador BEFORE INSERT OR UPDATE OF status de seller_verification: con una solicitud por decidir no entra otra de la misma persona, ni se reabre una anterior. Contesta 23505.';

REVOKE ALL ON FUNCTION vicino_guard.una_verificacion_abierta() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER una_verificacion_abierta_trg
  BEFORE INSERT OR UPDATE OF status ON public.seller_verification
  FOR EACH ROW EXECUTE FUNCTION vicino_guard.una_verificacion_abierta();
