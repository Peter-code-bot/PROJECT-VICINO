BEGIN;

-- Piloto: ninguna fila existente se modifica. El canal administrativo no
-- acredita por si solo consentimiento: el operador debe revisar el local y
-- el punto publico antes del UPDATE individual en el Dashboard.
CREATE FUNCTION public.restringir_exacta_a_local_revisado()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $fn$
DECLARE
  v_claims jsonb;
BEGIN
  -- Revocar, quitar ubicacion y las operaciones aproximadas siguen disponibles.
  IF NEW.ubicacion_precision IS DISTINCT FROM 'exacta' OR NEW.ubicacion_geo IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    -- La aprobacion pertenece a este local y a este titular. Cambiar esas
    -- condiciones permite guardar, pero revoca el punto antes de derivarlo.
    IF OLD.ubicacion_precision = 'exacta'
       AND (NEW.tipo_entrega::text IS DISTINCT FROM 'recoger_local'
         OR NEW.creador_id IS DISTINCT FROM OLD.creador_id) THEN
      NEW.ubicacion_precision := 'aproximada';
      RETURN NEW;
    END IF;
    -- Guardar precio/fotos u otros datos no revoca una revision ya concedida.
    IF OLD.ubicacion_precision = 'exacta'
       AND public.ST_AsEWKB(NEW.ubicacion_geo::public.geometry)
         IS NOT DISTINCT FROM public.ST_AsEWKB(OLD.ubicacion_geo::public.geometry) THEN
      RETURN NEW;
    END IF;
    -- Solo conexion administrativa directa: ni service_role ni una funcion
    -- SECURITY DEFINER llamada desde una sesion de cliente concede esta via.
    IF current_user = 'postgres' AND session_user = 'postgres'
       AND nullif(current_setting('request.jwt.claim.sub', true), '') IS NULL
       AND nullif(current_setting('request.jwt.claim.role', true), '') IS NULL THEN
      v_claims := coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
      IF nullif(v_claims->>'sub', '') IS NULL AND nullif(v_claims->>'role', '') IS NULL
         AND OLD.ubicacion_precision IN ('aproximada', 'exacta')
         AND OLD.estatus::text = 'disponible' AND NEW.estatus::text = 'disponible'
         AND OLD.is_hidden = false AND NEW.is_hidden = false
         AND OLD.tipo_entrega::text = 'recoger_local' AND NEW.tipo_entrega::text = 'recoger_local'
         AND NEW.creador_id = OLD.creador_id THEN
        -- El UPDATE en Dashboard bloquea el perfil antes que el anuncio, en
        -- el mismo orden que la revocacion AFTER UPDATE de profiles.
        PERFORM 1 FROM public.profiles p
          WHERE p.id = NEW.creador_id AND p.is_hidden = false
            AND p.es_vendedor = true AND p.seller_type::text = 'business'
          FOR SHARE;
        IF FOUND THEN
          RETURN NEW;
        END IF;
      END IF;
    END IF;
  END IF;
  RAISE EXCEPTION 'La ubicacion exacta requiere revision administrativa de un local establecido'
    USING ERRCODE = '42501';
END;
$fn$;
REVOKE ALL ON FUNCTION public.restringir_exacta_a_local_revisado() FROM PUBLIC, anon, authenticated, service_role;
-- BEFORE se ordena alfabeticamente: despues de los ajustes previos y antes
-- de zz_ubicacion_publica_derivada, que deriva el punto y su revision.
CREATE TRIGGER zy_exacta_solo_local_revisado
  BEFORE INSERT OR UPDATE ON public.products_services
  FOR EACH ROW EXECUTE FUNCTION public.restringir_exacta_a_local_revisado();

-- Solo revoca; no concede nuevas exactas. SECURITY DEFINER permite que la
-- perdida de elegibilidad cierre todas las exactas aun bajo permisos de cliente.
CREATE FUNCTION public.revocar_exactas_de_perfil_no_elegible()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $fn$
BEGIN
  UPDATE public.products_services
    SET ubicacion_precision = 'aproximada'
    WHERE creador_id = OLD.id AND ubicacion_precision = 'exacta';
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION public.revocar_exactas_de_perfil_no_elegible() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER revocar_exactas_al_perder_local
  AFTER UPDATE ON public.profiles
  FOR EACH ROW
  WHEN ((OLD.is_hidden = false AND OLD.es_vendedor = true AND OLD.seller_type::text = 'business')
    AND NOT (NEW.is_hidden IS NOT DISTINCT FROM false AND NEW.es_vendedor IS NOT DISTINCT FROM true
      AND NEW.seller_type::text IS NOT DISTINCT FROM 'business'))
  EXECUTE FUNCTION public.revocar_exactas_de_perfil_no_elegible();

-- Reversion estructural, solo tras revisar las implicaciones de reabrir exacta:
-- DROP TRIGGER revocar_exactas_al_perder_local ON public.profiles;
-- DROP FUNCTION public.revocar_exactas_de_perfil_no_elegible();
-- DROP TRIGGER zy_exacta_solo_local_revisado ON public.products_services;
-- DROP FUNCTION public.restringir_exacta_a_local_revisado();
COMMIT;
