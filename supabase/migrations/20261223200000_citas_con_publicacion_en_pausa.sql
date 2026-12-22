-- Con la publicacion en pausa, la cita sigue diciendo que es y donde.
--
-- block_aware_products_select solo enseña las publicaciones disponibles. En cuanto quien vende
-- la pausa, se agota o la elimina, quien agendo deja de leerla: su cita sigue confirmada y la
-- pantalla ya no puede decir que agendo ni adonde ir.
--
--   * publicaciones_de_mis_citas da el titulo de la publicacion de cada cita propia que se pida.
--   * La direccion, solo con la cita confirmada, desde 30 dias antes y hasta que termina, en
--     hora de Puebla. Es el texto que la publicacion enseña a cualquiera mientras esta
--     disponible. El plazo es porque una cita puede ser de cualquier fecha: con una muy lejana,
--     quien vende cambia de direccion y se seguiria enseñando la nueva durante meses.
--   * Nada de una publicacion en borrador u oculta por moderacion, de una cuenta suspendida, ni
--     entre dos personas con un bloqueo en cualquier sentido.
--   * La tabla no se abre: sus reglas de lectura no cambian.
--
-- Orden con la app: da igual. Sin la funcion, la app nueva dice lo mismo que hoy, y la de antes
-- no la usa.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261223200000_citas_con_publicacion_en_pausa_rollback.sql
-- Prueba: scripts/test-citas-con-publicacion-en-pausa-sql.ts

-- SECURITY DEFINER porque quien agendo ya no puede leer la publicacion. El candado es la cita:
-- solo se agenda sobre una publicacion disponible, y aqui solo cuentan las de quien llama.
CREATE OR REPLACE FUNCTION public.publicaciones_de_mis_citas(p_citas uuid[])
RETURNS TABLE(cita_id uuid, titulo text, ubicacion text)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT a.id,
         p.titulo,
         -- Una hora de fin igual o menor que la de inicio es del dia siguiente. En el minuto en
         -- que termina todavia cuenta, como en la app (lib/citas/pasada.ts).
         CASE WHEN a.status = 'confirmed'
               AND a.appointment_date + a.appointment_end
                     + CASE WHEN a.appointment_end <= a.appointment_start THEN interval '1 day' ELSE interval '0' END
                   BETWEEN reloj.ahora AND reloj.ahora + interval '30 days'
              THEN p.ubicacion
         END
    FROM (SELECT date_trunc('minute', now() AT TIME ZONE 'America/Mexico_City') AS ahora) reloj
    CROSS JOIN public.appointments a
    JOIN public.products_services p ON p.id = a.product_id
    JOIN public.profiles v ON v.id = p.creador_id
   WHERE a.id = ANY (p_citas)
     AND (SELECT auth.uid()) IN (a.buyer_id, a.seller_id)
     AND p.estatus <> 'borrador'
     AND NOT p.is_hidden
     AND NOT v.is_hidden
     AND NOT (p.creador_id = ANY ((SELECT vicino_guard.bloqueados_conmigo())::uuid[]));
$fn$;

COMMENT ON FUNCTION public.publicaciones_de_mis_citas(uuid[]) IS
  'Titulo de la publicacion de cada cita propia que se pida, y su direccion desde 30 dias antes y hasta que la cita termina. Para cuando esta en pausa, agotada o eliminada y la RLS ya no deja leerla.';

REVOKE EXECUTE ON FUNCTION public.publicaciones_de_mis_citas(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publicaciones_de_mis_citas(uuid[]) TO authenticated;

DO $verify$
BEGIN
  IF NOT has_function_privilege('authenticated', 'public.publicaciones_de_mis_citas(uuid[])', 'EXECUTE')
     OR has_function_privilege('anon', 'public.publicaciones_de_mis_citas(uuid[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'los permisos de publicaciones_de_mis_citas no son los que se esperaban';
  END IF;
END
$verify$;
