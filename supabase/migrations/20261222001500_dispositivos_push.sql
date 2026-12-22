-- Avisos por dispositivo: cada telefono con su token y en una sola cuenta.
--
-- Un token de FCM es de un telefono, no de una persona. Hasta aqui cada cuenta
-- guardaba uno, en profiles.fcm_token. Esta tabla guarda todos los telefonos de
-- cada cuenta y es la que recorre send-push.
--
-- La app no cambia: sigue escribiendo la columna (hooks/usePushNotifications.ts,
-- lib/cuentas/puertos.ts y la accion signOut) y un trigger la pasa a la tabla en
-- la misma operacion:
--   * registrar un token lo quita de cualquier otra cuenta: es la llave primaria;
--   * soltarlo (NULL) quita el telefono de esa sesion y deja los demas;
--   * cerrar una sesion, desde donde sea, quita su telefono: GoTrue borra la fila
--     de auth.sessions y la llave foranea hace el resto.
--
-- ORDEN. Primero esta migracion y despues el send-push que lee la tabla. El de
-- antes sigue funcionando con la columna, que no se retira.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se aplica entera y de
-- una vez, para que ningun token cambie entre la copia y el trigger. Repetirla
-- falla en el CREATE TABLE sin cambiar nada.
-- Prueba: scripts/test-dispositivos-push-sql.ts
-- Reversion: docs/rollback/20261222001500_dispositivos_push_rollback.sql

SET LOCAL lock_timeout = '5s';

CREATE TABLE public.dispositivos_push (
  token text PRIMARY KEY CHECK (char_length(token) BETWEEN 1 AND 2048),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  -- Una sesion vive en un solo telefono. NULL: el token venia de la columna y nadie
  -- ha abierto la app en esa cuenta; el primer telefono que la abra lo sustituye.
  sesion_id uuid UNIQUE REFERENCES auth.sessions(id) ON DELETE CASCADE,
  registrado_en timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dispositivos_push_user_id_idx ON public.dispositivos_push (user_id);
COMMENT ON TABLE public.dispositivos_push IS
  'Telefonos que reciben avisos push. La escribe el trigger de profiles.fcm_token y la lee send-push.';

ALTER TABLE public.dispositivos_push ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.dispositivos_push FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, DELETE ON public.dispositivos_push TO service_role;

-- Los tokens que ya hay. Uno que esta en dos cuentas no dice de cual es el
-- telefono: se quita de las dos, y se registra solo al abrir la app. El de una
-- cuenta sin sesiones abiertas no se copia.
UPDATE public.profiles SET fcm_token = NULL
 WHERE fcm_token IN (SELECT p.fcm_token FROM public.profiles p GROUP BY p.fcm_token HAVING count(*) > 1);
INSERT INTO public.dispositivos_push (token, user_id)
SELECT p.fcm_token, p.id FROM public.profiles p
 WHERE p.fcm_token <> '' AND EXISTS (SELECT 1 FROM auth.sessions s WHERE s.user_id = p.id);

CREATE FUNCTION public.sincronizar_dispositivo_push() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_token text := nullif(NEW.fcm_token, '');
  v_es_la_cuenta boolean := coalesce(auth.uid() = NEW.id, false);
  v_sesion uuid := CASE WHEN v_es_la_cuenta THEN (auth.jwt() ->> 'session_id')::uuid END;
  v_abierta boolean;
BEGIN
  IF v_token IS NULL THEN
    -- La cuenta suelta el telefono de su sesion y el que venia de la columna. Si
    -- escribe otro (el servidor, o el UPDATE de abajo), solo el token que habia.
    DELETE FROM public.dispositivos_push d
     WHERE d.user_id = NEW.id
       AND CASE WHEN v_es_la_cuenta THEN d.sesion_id IS NULL OR d.sesion_id = v_sesion
                ELSE d.token = OLD.fcm_token END;
    RETURN NULL;
  END IF;

  -- Primero la sesion y luego los telefonos, como GoTrue al cerrarla: asi salir y
  -- registrar a la vez no se traban.
  PERFORM 1 FROM auth.sessions s WHERE s.id = v_sesion FOR KEY SHARE;
  v_abierta := FOUND;

  UPDATE public.profiles p SET fcm_token = NULL WHERE p.fcm_token = v_token AND p.id <> NEW.id;

  -- El token deja a quien lo tuviera, y el telefono, el token anterior si FCM se
  -- lo cambio. La cuenta suelta tambien el que venia de la columna, como hasta
  -- ahora: no tiene sesion que cerrar, y puede ser de un telefono perdido.
  DELETE FROM public.dispositivos_push d
   WHERE d.token = v_token OR d.sesion_id = v_sesion
      OR (v_abierta AND d.user_id = NEW.id AND d.sesion_id IS NULL);

  -- Una sesion cerrada no recibe avisos, aunque su JWT siga vigente un rato.
  IF v_abierta THEN
    INSERT INTO public.dispositivos_push (token, user_id, sesion_id)
    VALUES (v_token, NEW.id, v_sesion)
    -- Solo si otra cuenta lo registra a la vez.
    ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, sesion_id = EXCLUDED.sesion_id;
  END IF;
  RETURN NULL;
END;
$fn$;
REVOKE ALL ON FUNCTION public.sincronizar_dispositivo_push() FROM PUBLIC, anon, authenticated;

-- UPDATE OF y no una comparacion de valores: al volver a entrar, el token puede
-- ser el mismo que ya tenia la columna y aun asi hay que registrar el telefono.
CREATE TRIGGER sincronizar_dispositivo_push
  AFTER UPDATE OF fcm_token ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.sincronizar_dispositivo_push();

-- Comprobar que sirvio. Si algo no cuajo, revienta y se deshace todo.
DO $verify$
BEGIN
  -- El trigger corre con los permisos de quien aplica esto. Sin ver las sesiones,
  -- todas le parecerian cerradas y no registraria ningun telefono; y FOR KEY SHARE
  -- pide UPDATE: sin el, la app no podria guardar el token.
  IF NOT has_table_privilege(current_user, 'auth.sessions', 'SELECT')
     OR NOT has_table_privilege(current_user, 'auth.sessions', 'UPDATE')
     OR row_security_active('auth.sessions') THEN
    RAISE EXCEPTION '% no puede leer y bloquear las filas de auth.sessions', current_user;
  END IF;
  IF has_table_privilege('anon', 'public.dispositivos_push', 'SELECT, INSERT, UPDATE, DELETE')
     OR has_table_privilege('authenticated', 'public.dispositivos_push', 'SELECT, INSERT, UPDATE, DELETE') THEN
    RAISE EXCEPTION 'el cliente quedo con permisos sobre dispositivos_push';
  END IF;
  IF NOT has_column_privilege('authenticated', 'public.profiles', 'fcm_token', 'UPDATE') THEN
    RAISE EXCEPTION 'authenticated no puede escribir fcm_token: no se registraria ningun telefono';
  END IF;
END
$verify$;
