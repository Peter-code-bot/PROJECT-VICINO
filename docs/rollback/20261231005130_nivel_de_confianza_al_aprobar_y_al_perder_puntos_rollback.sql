-- Reversion de 20261231005130_nivel_de_confianza_al_aprobar_y_al_perder_puntos.sql.
-- Deja las dos funciones, el disparador y el permiso de la ficha como los dejo 20261231001900. No toca ningun nivel ni ninguna ficha,
-- y la web no cambia. Se corre a mano como postgres, entera; se puede repetir.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Antes que el permiso: al crear la ficha, el perfil ya no cambia.
CREATE OR REPLACE TRIGGER sync_trust_level
  AFTER UPDATE OF current_level ON public.trust_level_verification
  FOR EACH ROW EXECUTE FUNCTION public.update_profile_trust_level();

CREATE OR REPLACE FUNCTION public.update_profile_trust_level()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
  UPDATE public.profiles p
     SET trust_level = CASE
           -- El sello sube o se confirma: queda el mayor.
           WHEN NEW.current_level >= OLD.current_level THEN greatest(p.trust_level, NEW.current_level)
           -- El sello se retira: baja lo que el dio. Un nivel mayor se gano por otro lado.
           WHEN p.trust_level > OLD.current_level THEN p.trust_level
           ELSE NEW.current_level
         END,
         updated_at = now()
   WHERE p.id = NEW.user_id;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_trust_level_from_points()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  new_level public.trust_level;
  old_level public.trust_level;
BEGIN
  old_level := OLD.trust_level;

  new_level := CASE
    WHEN NEW.trust_points >= 1000 THEN 'elite'::public.trust_level
    WHEN NEW.trust_points >= 500 THEN 'estrella'::public.trust_level
    WHEN NEW.trust_points >= 200 THEN 'confiable'::public.trust_level
    WHEN NEW.trust_points >= 50 THEN 'verificado'::public.trust_level
    ELSE 'nuevo'::public.trust_level
  END;

  -- Si los puntos no bajan, el nivel tampoco: el sello pudo darle uno mayor que el de sus puntos.
  IF coalesce(NEW.trust_points, 0) >= coalesce(OLD.trust_points, 0) THEN
    new_level := greatest(new_level, old_level);
  END IF;

  IF new_level != old_level THEN
    NEW.trust_level := new_level;

    -- Create notification on level up (only when going up)
    IF new_level > old_level THEN
      INSERT INTO public.notifications (user_id, tipo, titulo, mensaje, data)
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

REVOKE INSERT ON public.trust_level_verification FROM authenticated;
GRANT INSERT ON public.trust_level_verification TO authenticated;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231005130';

COMMIT;
