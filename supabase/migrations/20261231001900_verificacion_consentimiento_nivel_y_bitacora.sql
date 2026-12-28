-- Verificacion de identidad: tres reglas que quedan en la base.
--
--   tiene_consentimiento_biometrico   contesta por quien pregunta, y al servidor por cualquiera. Por otra persona contesta NULL.
--   El nivel de confianza             el sello nunca lo baja: aprobar deja el mayor entre el guardado y el del sello, y retirarlo
--                                     no toca un nivel ganado por encima. Y si los puntos no bajan, el nivel tampoco.
--   La bitacora de verificaciones     tambien se anota el cambio de estado hecho a mano en la base, sin persona (actor_id NULL).
--
-- COMO CONVIVEN LOS DOS NIVELES. profiles.trust_level lo escriben dos disparadores: el de los puntos (auto_update_trust_level) y
-- el del sello (sync_trust_level). Aprobar suma 30 puntos y despues pone el sello, asi que pasan los dos, en ese orden. Cada uno
-- respeta lo que dejo el otro mientras no haya motivo para bajar: para el de los puntos, perder puntos; para el del sello, que se
-- retire y que el nivel guardado no sea mayor que el que dio.
--
-- Que NO cambia: las firmas, los permisos, cuantos puntos da cada cosa, los avisos de subida ni ninguna fila de hoy.
--
-- ORDEN CON LA WEB: ninguno. La web de hoy ya pregunta el consentimiento con la sesion y el id de la misma persona.
--
-- FRENO. Los cuerpos tienen que ser los revisados el 28-dic-2026, o los de este archivo.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231001900_verificacion_consentimiento_nivel_y_bitacora_rollback.sql
-- Prueba: scripts/test-verificacion-consentimiento-y-nivel-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     RECORD;
  v_md5 TEXT;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.tiene_consentimiento_biometrico(uuid)', ARRAY['a7645a14b3ed7b1aca8637256143a853', 'ae43bcfd713a6463d4c93cbd7e7e2faa']),
      -- La viva y la que arma el repo dicen lo mismo con otros renglones.
      ('public.update_profile_trust_level()',          ARRAY['1eebd5988d2c0a4b77480578c9dbb8db', 'fc539663928320adbb217ce5051226ef', '8b1313d9fc22becc271851add5f34364']),
      ('public.update_trust_level_from_points()',      ARRAY['0f368811ec9cf6dae8f2642f14921c10', 'e6300cdd23892d2a36034ed1c420ec09']),
      -- No cambia: solo cuando se llama.
      ('vicino_guard.cambio_de_verificacion_se_anota()', ARRAY['28e49de0ca36657c4edd9794361c616c'])
    ) t(funcion, conocidas)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS NULL OR v_md5 <> ALL (v.conocidas) THEN
      RAISE EXCEPTION 'verificacion: el cuerpo vivo de % no es el revisado (md5 %). No se aplica nada.', v.funcion, coalesce(v_md5, 'no esta');
    END IF;
  END LOOP;
END
$freno$;

CREATE OR REPLACE FUNCTION public.tiene_consentimiento_biometrico(p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
  -- Sin ELSE: por otra persona no contesta ni que si ni que no.
  SELECT CASE WHEN p_user_id = (SELECT auth.uid()) OR (SELECT auth.role()) = 'service_role' THEN EXISTS (
    SELECT 1 FROM public.verification_consent c WHERE c.user_id = p_user_id AND c.tipo = 'biometrico'
  ) END;
$function$;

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

-- current_user es quien ejecuta la sentencia. Dentro de las funciones del panel es su dueno, pero ahi si hay persona y ellas ya
-- anotan lo suyo; sin persona, es alguien que entro directo a la base.
CREATE OR REPLACE TRIGGER trg_seller_verification_anota_cambio
  AFTER INSERT OR UPDATE ON public.seller_verification
  FOR EACH ROW
  WHEN (current_user = 'authenticated' OR (current_user = 'postgres' AND auth.uid() IS NULL))
  EXECUTE FUNCTION vicino_guard.cambio_de_verificacion_se_anota();

COMMENT ON FUNCTION vicino_guard.cambio_de_verificacion_se_anota() IS
  'Disparador AFTER INSERT OR UPDATE de seller_verification. Anota en audit_log (change_verification_status) el cambio de estado que una persona hace en la verificacion de otra, y el que se hace a mano en la base (actor_id NULL), en la misma transaccion.';

DO $despues$
BEGIN
  IF has_function_privilege('anon', 'public.tiene_consentimiento_biometrico(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.tiene_consentimiento_biometrico(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.tiene_consentimiento_biometrico(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'verificacion: cambio quien puede preguntar por el consentimiento. No se aplica nada.';
  END IF;
END
$despues$;
