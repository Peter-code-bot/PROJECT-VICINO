-- ===========================================================================
-- Reversion de 20261222220000_comunidades_al_eliminar.sql
--
-- archivar_comunidad, mis_solicitudes_union, nombrar_moderador_comunidad y
-- quitar_moderador_comunidad vuelven a la definicion que tenian antes, copiada
-- sin cambios (cuerpo, comentario y permisos): 20260912200000 la primera,
-- 20260912230000 la segunda y la cuarta, 20260912240000 la tercera.
--
-- No cambia datos: los eventos que ya se cancelaron al eliminar una comunidad
-- se quedan cancelados, y los avisos que salieron, tambien.
--
-- ANTES, LA WEB. El dialogo de eliminar dice que los proximos eventos se
-- cancelan con aviso: si esa web ya esta publicada, hay que revertirla tambien.
--
-- No revisa los cuerpos vivos antes de reemplazarlos. Se aplica a mano y
-- entera: el BEGIN y el COMMIT de abajo la hacen una sola transaccion. Se puede
-- correr dos veces.
--
-- DESPUES. La fila de la migracion se queda en el historial
-- (supabase_migrations.schema_migrations, version '20261222220000'). Para volver a
-- aplicarla con scripts/apply-migration.mjs hay que quitar antes esa fila: la
-- herramienta se niega a reaplicar una version.
-- ===========================================================================
BEGIN;

create or replace function public.archivar_comunidad(p_community_id uuid)
returns jsonb
language plpgsql
volatile security definer
set search_path to 'public'
as $function$
DECLARE v_viewer UUID;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;

  IF NOT (EXISTS (SELECT 1 FROM community_members m
                   WHERE m.community_id = p_community_id
                     AND m.user_id = v_viewer
                     AND m.left_at IS NULL
                     AND m.role = 'owner')
          OR public.has_role(v_viewer, 'admin'::app_role)) THEN
    -- El mensaje dice "administra" y no "fundo" porque la guardia de arriba
    -- comprueba el MANDO (owner en la fila de membresia viva) o admin, no la
    -- autoria. Quien fundo y traspaso recibia un mensaje que le negaba haber
    -- fundado, y quien heredo el mando archivaba sin haber fundado nada.
    RAISE EXCEPTION 'Solo quien administra la comunidad puede archivarla.' USING ERRCODE = '42501';
  END IF;

  UPDATE communities SET archived_at = now()
   WHERE id = p_community_id AND archived_at IS NULL;
  -- Cero filas significa que el uuid no existe o que ya estaba archivada
  -- (hallazgo I-16). Sin este IF, un admin -- que entra por la rama has_role de
  -- arriba y por tanto se salta la comprobacion de membresia -- recibia
  -- {"archivada": true} y creia haber archivado algo que sigue vivo: el mismo
  -- sintoma que el IF NOT FOUND de moderate_set_content_hidden existe para
  -- impedir, y que sus dos hermanas de este archivo ya comprobaban.
  --
  -- CONTRATO PARA LA UI: aqui el segundo toque NO es exito idempotente, al
  -- reves que en alternar_like_publicacion y alternar_membresia_comunidad.
  -- Archivar va detras de una confirmacion y no es un boton de alternar, asi
  -- que el P0002 significa "ya estaba archivada" y se pinta como tal, no como
  -- error rojo.
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object('id', p_community_id, 'archivada', TRUE);
END;
$function$;

comment on function public.archivar_comunidad(uuid) is
  'Cierre voluntario por el owner (o un admin). Archivar libera el nombre en su celda; ocultar por moderacion no. No existe DELETE de comunidad en v1: un borrado en cascada de un muro entero por un toque accidental no tiene vuelta.';

revoke all on function public.archivar_comunidad(uuid) from public, anon, authenticated;
grant execute on function public.archivar_comunidad(uuid) to authenticated;

create or replace function public.mis_solicitudes_union()
returns table (
  id uuid, community_id uuid, community_nombre text, status text,
  mensaje text, created_at timestamp with time zone, resolved_at timestamp with time zone
)
language plpgsql
stable security definer
set search_path to 'public'
as $function$
DECLARE v_viewer UUID;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN RETURN; END IF;

  RETURN QUERY
  SELECT r.id, r.community_id, c.nombre, r.status, r.mensaje, r.created_at, r.resolved_at
    FROM community_join_requests r
    JOIN communities c ON c.id = r.community_id
   WHERE r.user_id = v_viewer
   ORDER BY r.created_at DESC, r.id DESC
   LIMIT 50;
END;
$function$;

comment on function public.mis_solicitudes_union() is
  'Mis solicitudes de union, pendientes y resueltas, mas recientes primero. Sin sesion, cero filas.';

revoke all on function public.mis_solicitudes_union() from public, anon, authenticated;
grant execute on function public.mis_solicitudes_union() to authenticated;

create or replace function public.nombrar_moderador_comunidad(
  p_community_id uuid,
  p_user_id      uuid
)
returns jsonb
language plpgsql
volatile security definer
set search_path to 'public'
as $function$
DECLARE
  v_viewer UUID;
  v_rol    TEXT;
  v_n      INT;
  v_nombre TEXT;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF p_community_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;
  IF p_user_id = v_viewer THEN
    RAISE EXCEPTION 'Quien manda ya modera.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM community_members m
                  WHERE m.community_id = p_community_id AND m.user_id = v_viewer
                    AND m.left_at IS NULL AND m.role = 'owner') THEN
    RAISE EXCEPTION 'Solo quien administra la comunidad puede nombrar moderadores.' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:mando:' || p_community_id::text, 0));

  SELECT m.role INTO v_rol
    FROM community_members m
   WHERE m.community_id = p_community_id AND m.user_id = p_user_id AND m.left_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa persona no es miembro de la comunidad.' USING ERRCODE = 'P0002';
  END IF;

  IF v_rol <> 'moderator' THEN
    SELECT count(*) INTO v_n
      FROM community_members m
     WHERE m.community_id = p_community_id AND m.left_at IS NULL AND m.role = 'moderator';
    IF v_n >= public.comunidades_limite('moderadores_por_comunidad') THEN
      RAISE EXCEPTION 'Una comunidad puede tener hasta % moderadores.',
                      public.comunidades_limite('moderadores_por_comunidad')
        USING ERRCODE = '23514';
    END IF;

    -- Cuota por quien nombra, en cualquiera de sus comunidades: el bucle
    -- quitar/nombrar contra una misma persona era una manguera de
    -- notificaciones sin freno en la base.
    SELECT count(*) INTO v_n
      FROM community_post_quota q
     WHERE q.user_id = v_viewer AND q.tipo = 'moderador'
       AND q.created_at > now() - interval '24 hours';
    IF v_n >= public.comunidades_limite('moderadores_24h') THEN
      RAISE EXCEPTION 'Solo puedes nombrar % moderadores en 24 horas.',
                      public.comunidades_limite('moderadores_24h')
        USING ERRCODE = '23514';
    END IF;

    UPDATE community_members SET role = 'moderator'
     WHERE community_id = p_community_id AND user_id = p_user_id AND left_at IS NULL;

    INSERT INTO community_post_quota (user_id, tipo) VALUES (v_viewer, 'moderador');

    IF NOT public.hay_bloqueo_con(p_user_id) THEN
      SELECT c.nombre INTO v_nombre FROM communities c WHERE c.id = p_community_id;
      PERFORM public.comunidad_notifica(
        p_user_id, 'comunidad_moderador', 'Ahora eres moderador',
        'Te nombraron moderador de ' || COALESCE(v_nombre, 'una comunidad'),
        jsonb_build_object('community_id', p_community_id));
    END IF;
  END IF;

  SELECT count(*) INTO v_n
    FROM community_members m
   WHERE m.community_id = p_community_id AND m.left_at IS NULL AND m.role = 'moderator';

  RETURN jsonb_build_object('community_id', p_community_id, 'user_id', p_user_id,
                            'role', 'moderator', 'moderadores_count', v_n);
END;
$function$;

comment on function public.nombrar_moderador_comunidad(uuid, uuid) is
  'Solo el owner. El nombrado tiene que ser miembro vivo (P0002 si no). Tope moderadores_por_comunidad = 5 (23514) bajo la llave comunidad:mando, y cuota moderadores_24h = 10 nombramientos por quien nombra en el ledger (23514). Idempotente si ya era moderador (no gasta). Avisa al nombrado salvo bloqueo.';

revoke all on function public.nombrar_moderador_comunidad(uuid, uuid) from public, anon, authenticated;
grant execute on function public.nombrar_moderador_comunidad(uuid, uuid) to authenticated;

create or replace function public.quitar_moderador_comunidad(
  p_community_id uuid,
  p_user_id      uuid
)
returns jsonb
language plpgsql
volatile security definer
set search_path to 'public'
as $function$
DECLARE
  v_viewer UUID;
  v_rol    TEXT;
  v_n      INT;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF p_community_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM community_members m
                  WHERE m.community_id = p_community_id AND m.user_id = v_viewer
                    AND m.left_at IS NULL AND m.role = 'owner') THEN
    RAISE EXCEPTION 'Solo quien administra la comunidad puede quitar moderadores.' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:mando:' || p_community_id::text, 0));

  SELECT m.role INTO v_rol
    FROM community_members m
   WHERE m.community_id = p_community_id AND m.user_id = p_user_id AND m.left_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa persona no es miembro de la comunidad.' USING ERRCODE = 'P0002';
  END IF;
  IF v_rol = 'owner' THEN
    RAISE EXCEPTION 'El mando no se quita desde aqui.' USING ERRCODE = '22023';
  END IF;

  UPDATE community_members SET role = 'member'
   WHERE community_id = p_community_id AND user_id = p_user_id AND left_at IS NULL
     AND role = 'moderator';

  SELECT count(*) INTO v_n
    FROM community_members m
   WHERE m.community_id = p_community_id AND m.left_at IS NULL AND m.role = 'moderator';

  RETURN jsonb_build_object('community_id', p_community_id, 'user_id', p_user_id,
                            'role', 'member', 'moderadores_count', v_n);
END;
$function$;

comment on function public.quitar_moderador_comunidad(uuid, uuid) is
  'Solo el owner. Devuelve a member a un moderador vivo. Idempotente si ya era member; 22023 si es el owner; P0002 si no es miembro.';

revoke all on function public.quitar_moderador_comunidad(uuid, uuid) from public, anon, authenticated;
grant execute on function public.quitar_moderador_comunidad(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Comprobacion: los cuatro cuerpos son los de antes. Si no, se detiene y no
-- cambia nada.
-- ---------------------------------------------------------------------------
DO $verify_rollback$
DECLARE
  f record;
BEGIN
  FOR f IN
    SELECT e.firma, e.esperado, md5(replace(p.prosrc, chr(13) || chr(10), chr(10))) AS vivo
      FROM (VALUES
        ('public.archivar_comunidad(uuid)', 'df792a2e9bf8f15ee31cb8d5948b9c76'),
        ('public.mis_solicitudes_union()', 'cd1cbe74f851945e774c4bae6d2a15ce'),
        ('public.nombrar_moderador_comunidad(uuid, uuid)', '064762352155607eb5a90413dfa6151e'),
        ('public.quitar_moderador_comunidad(uuid, uuid)', 'bdf8d413034ed7e345a0fb82f5487a97')
      ) AS e(firma, esperado)
      LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(e.firma)
  LOOP
    IF f.vivo IS DISTINCT FROM f.esperado THEN
      RAISE EXCEPTION 'VERIFY ROLLBACK: % no es la de antes (md5 %)', f.firma, COALESCE(f.vivo, 'ninguno');
    END IF;
  END LOOP;
END;
$verify_rollback$;

COMMIT;
