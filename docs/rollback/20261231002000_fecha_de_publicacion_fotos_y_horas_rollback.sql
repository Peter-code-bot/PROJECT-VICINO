-- Reversion de 20261231002000_fecha_de_publicacion_fotos_y_horas.sql.
-- Deja la funcion, la regla y los permisos como estaban el 28-dic-2026. No toca ninguna publicacion, resena ni cita, y la web no
-- cambia. Se corre a mano como postgres, entera; se puede repetir.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.contadores_nacen_en_cero()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  -- Prueba social y moderacion no las decide quien publica.
  NEW.ventas_count := 0;
  NEW.vistas_count := 0;
  NEW.favoritos_count := 0;
  NEW.is_hidden := false;
  RETURN NEW;
END;
$function$;

ALTER TABLE public.reviews DROP CONSTRAINT IF EXISTS reviews_fotos_sin_huecos;

GRANT EXECUTE ON FUNCTION public.get_booked_slots(uuid, date) TO anon, authenticated, service_role;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231002000';

COMMIT;
