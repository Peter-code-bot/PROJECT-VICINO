-- La ultima conexion guardada de un perfil (profiles.last_seen_at) deja de leerse desde fuera, con o sin sesion.
-- La app no la usa: ninguna pantalla, funcion ni vista la lee. El servidor (service_role) la conserva.
-- No cambia ni borra datos: solo quita un permiso de lectura de una columna.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231001400_ultima_conexion_no_publica_rollback.sql.

SET LOCAL lock_timeout = '5s';

REVOKE SELECT (last_seen_at) ON public.profiles FROM PUBLIC, anon, authenticated;

DO $despues$
BEGIN
  IF has_column_privilege('anon', 'public.profiles', 'last_seen_at', 'SELECT')
     OR has_column_privilege('authenticated', 'public.profiles', 'last_seen_at', 'SELECT') THEN
    RAISE EXCEPTION 'La ultima conexion se sigue leyendo desde fuera (permiso de tabla entera?). No se aplica nada.';
  END IF;
  IF NOT has_column_privilege('anon', 'public.profiles', 'username', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.profiles', 'username', 'SELECT')
     OR NOT has_column_privilege('service_role', 'public.profiles', 'last_seen_at', 'SELECT') THEN
    RAISE EXCEPTION 'Se perdio un permiso que debia quedarse. No se aplica nada.';
  END IF;
END
$despues$;
