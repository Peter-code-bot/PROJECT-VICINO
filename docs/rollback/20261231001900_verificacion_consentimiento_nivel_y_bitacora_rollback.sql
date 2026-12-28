-- Reversion de 20261231001900_verificacion_consentimiento_nivel_y_bitacora.sql.
-- Deja las tres funciones y el disparador como corrian el 28-dic-2026. No toca ninguna verificacion, ningun nivel ni ninguna fila
-- de la bitacora: lo ya anotado se queda. La web no cambia. Se corre a mano como postgres, entera; se puede repetir.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.tiene_consentimiento_biometrico(p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM verification_consent
     WHERE user_id = p_user_id AND tipo = 'biometrico'
  );
$$;

CREATE OR REPLACE FUNCTION public.update_profile_trust_level()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  UPDATE profiles SET trust_level = NEW.current_level, updated_at = NOW()
  WHERE id = NEW.user_id;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_trust_level_from_points()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  new_level trust_level;
  old_level trust_level;
BEGIN
  old_level := OLD.trust_level;

  new_level := CASE
    WHEN NEW.trust_points >= 1000 THEN 'elite'::trust_level
    WHEN NEW.trust_points >= 500 THEN 'estrella'::trust_level
    WHEN NEW.trust_points >= 200 THEN 'confiable'::trust_level
    WHEN NEW.trust_points >= 50 THEN 'verificado'::trust_level
    ELSE 'nuevo'::trust_level
  END;

  IF new_level != old_level THEN
    NEW.trust_level := new_level;

    -- Create notification on level up (only when going up)
    IF new_level > old_level THEN
      INSERT INTO notifications (user_id, tipo, titulo, mensaje, data)
      VALUES (
        NEW.id,
        'trust_upgrade',
        '¡Subiste de nivel!',
        'Ahora eres ' || CASE new_level
          WHEN 'verificado' THEN 'Verificado 🔵'
          WHEN 'confiable' THEN 'Confiable 🟢'
          WHEN 'estrella' THEN 'Estrella ⭐'
          WHEN 'elite' THEN 'Élite 🏆'
          ELSE ''
        END,
        jsonb_build_object('old_level', old_level::TEXT, 'new_level', new_level::TEXT)
      );
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE TRIGGER trg_seller_verification_anota_cambio
  AFTER INSERT OR UPDATE ON public.seller_verification
  FOR EACH ROW
  WHEN (current_user = 'authenticated')
  EXECUTE FUNCTION vicino_guard.cambio_de_verificacion_se_anota();

COMMENT ON FUNCTION vicino_guard.cambio_de_verificacion_se_anota() IS
  'Disparador AFTER INSERT OR UPDATE de seller_verification. Anota en audit_log (change_verification_status) el cambio de estado que una persona hace en la verificacion de otra, en la misma transaccion.';

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231001900';

COMMIT;
