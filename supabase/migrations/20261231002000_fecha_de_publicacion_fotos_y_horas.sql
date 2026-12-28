-- Publicaciones, resenas y citas: tres reglas chicas que guarda la base.
--
--   products_services.created_at   la pone la base al publicar, igual que los contadores. Quien entra con un rol administrativo (las
--                                  semillas, el mantenimiento) conserva la que mande.
--   reviews.fotos                  cada foto es una direccion: ni nulas ni vacias. NOT VALID: aplicarla no revisa las de antes,
--                                  pero volver a guardar una si (ocultarla, o la baja de quien la recibio). Sin fotos sigue valiendo,
--                                  con la lista vacia o sin lista.
--   get_booked_slots               la llama solo el servidor. La web pregunta las horas ocupadas con get_booked_ranges, con sesion.
--
-- Que NO cambia: la firma ni los permisos de las demas, que se puede editar de una publicacion, ni ninguna fila.
--
-- ORDEN CON LA WEB: ninguno. La de hoy no manda la fecha, sube las fotos con su direccion y ya no llama a get_booked_slots.
--
-- ANTES DE APLICAR, contar las resenas con un hueco. Tiene que dar 0; si no, primero se corrigen sus fotos:
--   SELECT count(*) FROM public.reviews WHERE array_position(fotos, NULL) IS NOT NULL OR array_position(fotos, '') IS NOT NULL;
--
-- FRENO. contadores_nacen_en_cero tiene que ser la de 20260827130000, o la de este archivo.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231002000_fecha_de_publicacion_fotos_y_horas_rollback.sql
-- Prueba: scripts/test-fecha-de-publicacion-fotos-y-horas-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_md5 TEXT := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.contadores_nacen_en_cero()'));
BEGIN
  IF v_md5 IS NULL OR v_md5 NOT IN ('caa62f4f587aad07876a6d6126ec71e1', 'f7838e075773e3f31bed89a572669a47') THEN
    RAISE EXCEPTION 'publicaciones: contadores_nacen_en_cero no es la revisada (md5 %). No se aplica nada.', coalesce(v_md5, 'no esta');
  END IF;
END
$freno$;

CREATE OR REPLACE FUNCTION public.contadores_nacen_en_cero()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  -- El rol de la peticion: current_user aqui es siempre el dueno de la funcion. Sin SET ROLE vale 'none'.
  v_rol TEXT := coalesce(nullif(current_setting('role', true), 'none'), session_user);
BEGIN
  -- Prueba social y moderacion no las decide quien publica.
  NEW.ventas_count := 0;
  NEW.vistas_count := 0;
  NEW.favoritos_count := 0;
  NEW.is_hidden := false;
  -- La fecha tampoco: ordena Inicio, Buscar y «Cerca de ti».
  IF v_rol NOT IN ('postgres', 'supabase_admin', 'service_role') THEN
    NEW.created_at := now();
  END IF;
  RETURN NEW;
END;
$function$;

DO $regla$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
                  WHERE conrelid = 'public.reviews'::regclass AND conname = 'reviews_fotos_sin_huecos') THEN
    ALTER TABLE public.reviews ADD CONSTRAINT reviews_fotos_sin_huecos
      CHECK (array_position(fotos, NULL) IS NULL AND array_position(fotos, '') IS NULL) NOT VALID;
  END IF;
END
$regla$;

REVOKE EXECUTE ON FUNCTION public.get_booked_slots(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_booked_slots(uuid, date) TO service_role;

DO $despues$
BEGIN
  IF has_function_privilege('anon', 'public.get_booked_slots(uuid, date)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.get_booked_slots(uuid, date)', 'EXECUTE') THEN
    RAISE EXCEPTION 'citas: get_booked_slots se sigue llamando desde fuera. No se aplica nada.';
  END IF;
  -- La que usa la web se queda.
  IF NOT has_function_privilege('authenticated', 'public.get_booked_ranges(uuid, date)', 'EXECUTE') THEN
    RAISE EXCEPTION 'citas: falta get_booked_ranges. No se aplica nada.';
  END IF;
END
$despues$;
