-- Al quitar una publicación con citas por venir, la campana de quien agendó dice qué pasa con la suya.
--
-- Quitar una publicación no cancela sus citas: siguen confirmadas hasta que una de las dos personas las cancele. Quien vende ya lo
-- lee al confirmar; ahora también se entera quien agendó, con un aviso por cita que abre esa cita.
--
--   * Solo las confirmadas que todavía no empiezan, en hora de Puebla.
--   * Solo al pasar a 'eliminado'. Pausar, agotar o editar no avisa. Si el equipo la restaura y se quita de nuevo,
--     avisa otra vez de las citas que sigan en pie.
--   * Va con el tipo 'cita_agendada', que la campana ya sabe pintar y abrir. En el teléfono no suena: ese tipo suena desde
--     appointments, no desde la campana (20261222224103).
--   * La baja de una cuenta no pasa por aquí: no cambia el estado de sus publicaciones.
--
-- ORDEN CON LA WEB: da igual. La web no cambia, y la de hoy ya enseña estos avisos.
--
-- FRENO. La función no tiene que estar, o ser esta.
--
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica. Se puede repetir.
-- Reversión: docs/rollback/20261231003900_aviso_al_quitar_un_servicio_con_citas_rollback.sql
-- Prueba: scripts/test-aviso-al-quitar-un-servicio-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_md5 TEXT := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.avisar_citas_de_publicacion_quitada()'));
BEGIN
  IF v_md5 IS NOT NULL AND v_md5 <> 'f387bf6b400505b9df0a2245314ad6f8' THEN
    RAISE EXCEPTION 'avisar_citas_de_publicacion_quitada no es la revisada (md5 %). No se aplica nada.', v_md5;
  END IF;
END
$freno$;

-- SECURITY DEFINER: nadie escribe avisos con su sesión, y los de aquí son para otra persona.
CREATE OR REPLACE FUNCTION public.avisar_citas_de_publicacion_quitada()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  -- Las citas se guardan en hora de Puebla.
  v_ahora timestamp := now() AT TIME ZONE 'America/Mexico_City';
BEGIN
  INSERT INTO public.notifications (user_id, tipo, titulo, mensaje, data)
  SELECT a.buyer_id, 'cita_agendada', 'Quitaron la publicación de tu cita',
         -- Lo oculto por moderación no dice qué era.
         CASE WHEN NEW.is_hidden THEN 'Esa publicación ya no está' ELSE '"' || NEW.titulo || '" ya no está publicado' END
           || ', pero tu cita del ' || to_char(a.appointment_date, 'DD/MM') || ' a las '
           || to_char(a.appointment_start, 'FMHH12:MI AM')
           || ' sigue en pie. Si ya no te sirve, cancélala desde aquí.',
         jsonb_build_object('appointment_id', a.id,
                            'appointment_date', a.appointment_date,
                            'appointment_start', a.appointment_start)
    FROM public.appointments a
   WHERE a.product_id = NEW.id
     AND a.status = 'confirmed'
     AND a.appointment_date >= v_ahora::date
     AND a.appointment_date + a.appointment_start > v_ahora;
  RETURN NULL;

EXCEPTION WHEN OTHERS THEN
  -- Que falle el aviso no impide quitar la publicación. Queda en el registro de Postgres.
  RAISE WARNING 'no se pudo avisar de las citas de la publicacion %: % (sqlstate %)', NEW.id, SQLERRM, SQLSTATE;
  RETURN NULL;
END;
$fn$;

COMMENT ON FUNCTION public.avisar_citas_de_publicacion_quitada() IS
  'Al quitar una publicación, le dice en su campana a cada persona con una cita por venir que su cita sigue en pie.';

-- Función interna de disparador, nunca RPC.
REVOKE ALL ON FUNCTION public.avisar_citas_de_publicacion_quitada() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER avisar_citas_de_publicacion_quitada_trg
  AFTER UPDATE OF estatus ON public.products_services
  FOR EACH ROW
  WHEN (NEW.estatus = 'eliminado' AND OLD.estatus IS DISTINCT FROM NEW.estatus)
  EXECUTE FUNCTION public.avisar_citas_de_publicacion_quitada();

-- Lo que tiene que quedar. Si algo no cuadra, no se aplica nada.
DO $verify$
DECLARE
  v_rol TEXT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.avisar_citas_de_publicacion_quitada()') AND p.prosecdef
                    AND md5(replace(p.prosrc, chr(13), '')) = 'f387bf6b400505b9df0a2245314ad6f8'
                    AND p.proconfig @> ARRAY['search_path=""']) THEN
    RAISE EXCEPTION 'avisar_citas_de_publicacion_quitada: no quedó como se esperaba';
  END IF;
  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_function_privilege(v_rol, 'public.avisar_citas_de_publicacion_quitada()', 'EXECUTE') THEN
      RAISE EXCEPTION 'avisar_citas_de_publicacion_quitada: % no la debe poder llamar', v_rol;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                  WHERE t.tgrelid = 'public.products_services'::regclass
                    AND t.tgname = 'avisar_citas_de_publicacion_quitada_trg' AND t.tgenabled = 'O') THEN
    RAISE EXCEPTION 'falta el disparador avisar_citas_de_publicacion_quitada_trg';
  END IF;
END
$verify$;
