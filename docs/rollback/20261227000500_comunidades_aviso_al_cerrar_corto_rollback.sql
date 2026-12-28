-- Reversión de 20261227000500_comunidades_aviso_al_cerrar_corto.sql.
-- Vuelve a dejar archivar_comunidad como en 20261223190000: el aviso nombra todos los eventos. No hace falta cambiar la
-- web, y los avisos ya enviados se quedan como están.

BEGIN;

create or replace function public.archivar_comunidad(p_community_id uuid)
returns jsonb
language plpgsql
volatile security definer
set search_path to 'public'
as $function$
DECLARE
  v_viewer UUID;
  v_nombre TEXT;
  v_oculta BOOLEAN;
  v_aviso  RECORD;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:mando:' || p_community_id::text, 0));
  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:eventos:' || p_community_id::text, 0));

  -- Un admin de VICINO, o el owner en su fila viva con la cuenta activa.
  IF public.has_role(v_viewer, 'admin'::app_role) IS NOT TRUE THEN
    IF (SELECT vicino_guard.cuenta_suspendida()) THEN
      RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM community_members m
                    WHERE m.community_id = p_community_id
                      AND m.user_id = v_viewer
                      AND m.left_at IS NULL
                      AND m.role = 'owner') THEN
      -- El mensaje dice "administra" y no "fundo" porque la guardia de arriba
      -- comprueba el MANDO (owner en la fila de membresia viva) o admin, no la
      -- autoria. Quien fundo y traspaso recibia un mensaje que le negaba haber
      -- fundado, y quien heredo el mando archivaba sin haber fundado nada.
      RAISE EXCEPTION 'Solo quien administra la comunidad puede archivarla.' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Cero filas significa que el uuid no existe o que ya estaba archivada
  -- (hallazgo I-16): un admin, que se salta la comprobacion de membresia, no
  -- debe creer que archivo algo que no existe. Con la llave de mando tomada
  -- nadie mas la archiva entre esta lectura y el UPDATE de abajo.
  --
  -- CONTRATO PARA LA UI: aqui el segundo toque NO es exito idempotente, al
  -- reves que en alternar_like_publicacion y alternar_membresia_comunidad.
  -- Archivar va detras de una confirmacion y no es un boton de alternar, asi
  -- que el P0002 significa "ya estaba archivada" y se pinta como tal, no como
  -- error rojo.
  SELECT c.nombre, c.is_hidden INTO v_nombre, v_oculta
    FROM communities c
   WHERE c.id = p_community_id AND c.archived_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  -- Los eventos que faltan por terminar: se toman todas sus filas, por id, y
  -- despues cada una se escribe una sola vez. Un solo aviso por persona, con
  -- todos los eventos a los que iba; quienes iban a los mismos salen juntos.
  PERFORM 1
     FROM community_events e
    WHERE e.community_id = p_community_id
      AND e.cancelado_at IS NULL
      AND public.comunidad_evento_fin(e.inicia_at, e.termina_at) >= now()
    ORDER BY e.id
      FOR UPDATE;

  FOR v_aviso IN
    WITH cancelados AS (
      UPDATE community_events e
         SET cancelado_at = now(),
             updated_at   = now()
       WHERE e.community_id = p_community_id
         AND e.cancelado_at IS NULL
         AND public.comunidad_evento_fin(e.inicia_at, e.termina_at) >= now()
      RETURNING e.id, e.inicia_at, e.oculto_por_moderacion,
                e.titulo || ' ('
                  || to_char(e.inicia_at AT TIME ZONE INTERVAL '-06:00', 'DD/MM/YYYY, FMHH12:MI a.m.')
                  || ')' AS cual
    ), por_persona AS (
      SELECT r.user_id, count(*) AS cuantos,
             string_agg(c.cual, ', ' ORDER BY c.inicia_at, c.id) AS cuales
        FROM cancelados c
        JOIN community_event_rsvps r ON r.event_id = c.id
       WHERE NOT v_oculta
         AND NOT c.oculto_por_moderacion
         AND r.user_id <> v_viewer
         AND NOT (r.user_id = ANY ((SELECT vicino_guard.bloqueados_conmigo())::uuid[]))
       GROUP BY r.user_id
    )
    SELECT p.cuantos, p.cuales, array_agg(p.user_id) AS personas
      FROM por_persona p
     GROUP BY p.cuantos, p.cuales
  LOOP
    PERFORM public.comunidad_notifica_varios(
      v_aviso.personas,
      'comunidad_evento',
      CASE WHEN v_aviso.cuantos = 1 THEN 'Evento cancelado en ' ELSE 'Eventos cancelados en ' END || v_nombre,
      CASE WHEN v_aviso.cuantos = 1
           THEN v_aviso.cuales || ' fue cancelado: la comunidad ya no existe.'
           ELSE 'Se cancelaron ' || v_aviso.cuantos || ' eventos a los que ibas: ' || v_aviso.cuales
                  || '. La comunidad ya no existe.'
      END,
      jsonb_build_object('accion', 'cancelado'));
  END LOOP;

  UPDATE communities SET archived_at = now()
   WHERE id = p_community_id AND archived_at IS NULL;

  RETURN jsonb_build_object('id', p_community_id, 'archivada', TRUE);
END;
$function$;

comment on function public.archivar_comunidad(uuid) is
  'Cierre voluntario por el owner con la cuenta activa, o por un admin. Toma las llaves comunidad:mando y comunidad:eventos, cancela los eventos sin cancelar que no han terminado (comunidad_evento_fin >= now()), avisa "cancelado" (comunidad_evento, sin community_id ni event_id: esas paginas dejan de abrir) a quien asiste, con los filtros de cancelar_evento_comunidad y un solo aviso por persona con todos los eventos a los que iba, y archiva. Uno oculto por moderacion, o cualquiera de una comunidad oculta, se cancela sin aviso. P0002 si no existe o ya estaba archivada, sin repetir avisos. Archivar libera el nombre en su celda; ocultar por moderacion no. Recuperarla a mano no devuelve sus eventos. No existe borrado de comunidad en v1: un borrado en cascada de un muro entero por un toque accidental no tiene vuelta.';

revoke all on function public.archivar_comunidad(uuid) from public, anon, authenticated;
grant execute on function public.archivar_comunidad(uuid) to authenticated;

DO $verify_rollback$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
       WHERE p.oid = to_regprocedure('public.archivar_comunidad(uuid)')) IS DISTINCT FROM 'b71dab5319aae8946e6e916c754fd404' THEN
    RAISE EXCEPTION 'VERIFY ROLLBACK: archivar_comunidad no quedó como antes';
  END IF;
END
$verify_rollback$;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261227000500';

COMMIT;
