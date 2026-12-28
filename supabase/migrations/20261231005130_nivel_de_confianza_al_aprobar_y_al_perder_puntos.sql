-- Nivel de confianza: el sello de identidad llega al perfil, y se queda mientras siga puesto.
--
--   update_profile_trust_level        tambien corre cuando la ficha del sello se crea, y no solo cuando cambia. Sigue quedando el
--                                     mayor entre el nivel guardado y el del sello.
--   update_trust_level_from_points    con el sello puesto, perder puntos no baja de «verificado». Sin sello recalcula como siempre.
--   La ficha del sello                una sesion entrega en ella sus pruebas, las mismas columnas al crearla que al cambiarla. El
--                                     nivel y las marcas los escribe quien aprueba (approve_verification_atomic).
--
-- Que NO cambia: las firmas, quien ejecuta cada funcion, cuantos puntos da cada cosa, los avisos ni ninguna fila de hoy. El nivel no
-- da permisos: solo se ensena.
--
-- ORDEN CON LA WEB: ninguno. La web lee esa ficha y no la escribe.
--
-- FRENO. Los cuerpos tienen que ser los de 20261231001900, o los de este archivo.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231005130_nivel_de_confianza_al_aprobar_y_al_perder_puntos_rollback.sql
-- Prueba: scripts/test-nivel-al-aprobar-y-al-perder-puntos-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     RECORD;
  v_md5 TEXT;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.update_profile_trust_level()',     ARRAY['8b1313d9fc22becc271851add5f34364', '0b50ff32fae2bf43d882c0d66230daa5']),
      ('public.update_trust_level_from_points()', ARRAY['e6300cdd23892d2a36034ed1c420ec09', 'cf1c17be66e6dd0a74b6a4baf87cfdc6'])
    ) t(funcion, conocidas)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS NULL OR v_md5 <> ALL (v.conocidas) THEN
      RAISE EXCEPTION 'nivel: el cuerpo vivo de % no es el revisado (md5 %). No se aplica nada.', v.funcion, coalesce(v_md5, 'no esta');
    END IF;
  END LOOP;
END
$freno$;

-- Antes que el disparador: lo que se escribe al crear la ficha ya cuenta para el nivel.
REVOKE INSERT ON public.trust_level_verification FROM authenticated;
GRANT INSERT (user_id, phone_number, selfie_url, id_front_url, id_back_url, address_proof_url)
  ON public.trust_level_verification TO authenticated;

CREATE OR REPLACE FUNCTION public.update_profile_trust_level()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
  UPDATE public.profiles p
     SET trust_level = CASE
           -- El sello se pone, sube o se confirma: queda el mayor.
           WHEN TG_OP = 'INSERT' OR NEW.current_level >= OLD.current_level THEN greatest(p.trust_level, NEW.current_level)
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
  -- Si bajan, el sello sostiene su nivel mientras siga puesto. No sube a nadie.
  ELSIF NEW.is_verified THEN
    new_level := greatest(new_level, least(old_level, 'verificado'::public.trust_level));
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

CREATE OR REPLACE TRIGGER sync_trust_level
  AFTER INSERT OR UPDATE OF current_level ON public.trust_level_verification
  FOR EACH ROW EXECUTE FUNCTION public.update_profile_trust_level();

DO $despues$
DECLARE
  v_columna TEXT;
BEGIN
  SELECT c.column_name INTO v_columna
    FROM information_schema.columns c
   WHERE c.table_schema = 'public' AND c.table_name = 'trust_level_verification'
     AND has_column_privilege('authenticated', 'public.trust_level_verification', c.column_name, 'INSERT')
     AND c.column_name <> ALL (ARRAY['user_id', 'phone_number', 'selfie_url', 'id_front_url', 'id_back_url', 'address_proof_url'])
   LIMIT 1;
  IF v_columna IS NOT NULL OR has_any_column_privilege('anon', 'public.trust_level_verification', 'INSERT') THEN
    RAISE EXCEPTION 'nivel: la ficha del sello acepta de una sesion mas que sus pruebas (%). No se aplica nada.', coalesce(v_columna, 'anon');
  END IF;
END
$despues$;
