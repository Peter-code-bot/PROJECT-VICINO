-- Reversión de 20261229001500_comunidades_buscar_y_mando.sql.
-- La web de después no se rompe sin ella: la caja de búsqueda se quita sola a la primera, y «Pasar la comunidad» deja de
-- salir. Donde todavía salga, al tocarlo dice que por ahora no se puede y se quita.
-- No toca filas: las comunidades que ya se pasaron se quedan con quien las administra hoy, y los avisos enviados también.
-- Se corre entera, a mano, como postgres. Se puede correr dos veces.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v record;
  v_md5 text;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.buscar_comunidades(text,double precision,double precision,integer)', NULL, '399136a2796642a61693a251fc131724'),
      ('public.pasar_mando_comunidad(uuid,uuid)', NULL, '08a6747acdd62bd0daf33e6a1933a3c9'),
      ('public.comunidad_traspasa_mando(uuid,uuid)', '264ab7990a2eac1f48c77ac9b895f09c', 'c9ab41053b3fefd35892a701be037cf5'),
      ('public.nombrar_moderador_comunidad(uuid,uuid)', 'c7570fcc35ef05f21fa8ae64f84a333f', 'f408c6a38cbab83d4c9c8e4abe4fec20'),
      ('public.editar_visibilidad_comunidad(uuid,boolean)', '05c7d18dd800aa9ad56c08661389cb57', '9b778d29390911d0939fae9d892556a0')
    ) AS t (firma, antes, nueva)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.firma));
    IF v_md5 IS DISTINCT FROM v.antes AND v_md5 IS DISTINCT FROM v.nueva THEN
      RAISE EXCEPTION 'FRENO: % cambió después (md5 %). Revierte antes la que la cambió.', v.firma, coalesce(v_md5, 'no existe');
    END IF;
  END LOOP;
END
$freno$;

DROP FUNCTION IF EXISTS public.buscar_comunidades(text, double precision, double precision, integer);
DROP FUNCTION IF EXISTS public.pasar_mando_comunidad(uuid, uuid);

-- El cuerpo y el comentario de 20260912200000.
create or replace function public.comunidad_traspasa_mando(
  p_community_id uuid,
  p_saliente     uuid
)
returns void
language plpgsql
volatile security definer
set search_path to 'public'
as $function$
DECLARE v_relevo uuid;
BEGIN
  -- LA LLAVE DE MANDO, AQUI Y NO EN CADA LLAMANTE. El mando es un invariante
  -- POR COMUNIDAD, no por usuario: dos salidas simultaneas de la misma
  -- comunidad tienen que serializarse aunque sean de dos personas distintas.
  -- Tomarla dentro es lo que garantiza que ningun camino se la olvide.
  --
  -- No introduce ciclo: esta funcion no pide ninguna llave de usuario, asi que
  -- el orden global usuario -> comunidad se sigue respetando. Y si el llamante
  -- ya la tiene (alternar_membresia_comunidad), volver a pedirla es un no-op:
  -- los advisory locks son reentrantes dentro de la misma transaccion.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:mando:' || p_community_id::text, 0));

  -- Mismo criterio determinista en los tres caminos: el miembro vivo mas
  -- antiguo por (joined_at, user_id). Que sea el MISMO es lo que hace el
  -- traspaso idempotente entre ellos.
  --
  -- FOR UPDATE es la coraza entera, y sustituye a las dos que habia. Bloquea la
  -- fila elegida en el mismo paso en que se elige, asi que no queda hueco entre
  -- el SELECT y el UPDATE: el borrado de esa fila -- delete_user_data o la
  -- cascada desde auth.users, los dos unicos caminos que NO toman la llave de
  -- mando -- ya no puede colarse en medio. Si la fila se borra o sale mientras
  -- tanto, LockRows la descarta y devuelve la SIGUIENTE candidata, que es
  -- exactamente lo que hay que hacer. Por eso ya no hace falta ningun
  -- IF NOT FOUND: v_relevo NULL significa "no queda nadie", nunca "fallo el
  -- UPDATE", y archivar deja de ser un efecto colateral de una carrera perdida.
  SELECT m.user_id INTO v_relevo
    FROM community_members m
   WHERE m.community_id = p_community_id
     AND m.user_id <> p_saliente
     AND m.left_at IS NULL
   ORDER BY m.joined_at ASC, m.user_id ASC
   LIMIT 1
     FOR UPDATE OF m;

  IF v_relevo IS NULL THEN
    UPDATE communities
       SET archived_at = COALESCE(archived_at, now()), owner_id = NULL
     WHERE id = p_community_id;
  ELSE
    UPDATE community_members SET role = 'owner'
     WHERE community_id = p_community_id AND user_id = v_relevo;
    UPDATE communities SET owner_id = v_relevo WHERE id = p_community_id;
  END IF;
END;
$function$;

comment on function public.comunidad_traspasa_mando(uuid, uuid) is
  'EL UNICO traspaso de mando del producto: lo llaman la rama SALIR de alternar_membresia_comunidad, el trigger comunidad_releva_mando y delete_user_data. Toma la llave comunidad:mando:<id> y elige al miembro vivo mas antiguo con FOR UPDATE, asi que la fila no puede desaparecer entre elegir y coronar. Si no queda nadie vivo, y SOLO en ese caso, archiva la comunidad y pone owner_id a NULL: archivar una comunidad con gente dentro no tiene vuelta atras en producto. No se concede a ningun rol: la llaman funciones SECURITY DEFINER y un trigger.';

revoke all on function public.comunidad_traspasa_mando(uuid, uuid) from public, anon, authenticated;

-- El cuerpo y el comentario de 20260912240000.
create or replace function public.editar_visibilidad_comunidad(
  p_community_id uuid,
  p_privada      boolean
)
returns jsonb
language plpgsql
volatile security definer
set search_path to 'public'
as $function$
DECLARE
  v_viewer UUID;
  v_actual BOOLEAN;
  v_canceladas INT := 0;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF p_community_id IS NULL OR p_privada IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM profiles pf WHERE pf.id = v_viewer AND pf.is_hidden) THEN
    RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM community_members m
                  WHERE m.community_id = p_community_id AND m.user_id = v_viewer
                    AND m.left_at IS NULL AND m.role = 'owner') THEN
    RAISE EXCEPTION 'Solo quien administra la comunidad puede cambiar su visibilidad.' USING ERRCODE = '42501';
  END IF;

  SELECT c.es_privada INTO v_actual
    FROM communities c WHERE c.id = p_community_id AND c.archived_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  IF v_actual IS DISTINCT FROM p_privada THEN
    UPDATE communities SET es_privada = p_privada WHERE id = p_community_id;
  END IF;

  -- Publica: las pendientes ya no tienen sentido (se entra con un toque) y el
  -- panel no ensena la cola en publicas. Se cancelan, tambien si ya era
  -- publica (idempotente y limpia restos).
  IF NOT p_privada THEN
    UPDATE community_join_requests
       SET status = 'cancelada', resolved_at = now()
     WHERE community_id = p_community_id AND status = 'pendiente';
    GET DIAGNOSTICS v_canceladas = ROW_COUNT;
  END IF;

  RETURN jsonb_build_object('id', p_community_id, 'es_privada', p_privada,
                            'solicitudes_canceladas', v_canceladas);
END;
$function$;

comment on function public.editar_visibilidad_comunidad(uuid, boolean) is
  'Cambia es_privada. Solo el mando (owner en su fila viva), cuenta no suspendida, comunidad no archivada. Idempotente: pedir el valor que ya tiene no hace nada. Al abrir (p_privada = false) cancela las solicitudes pendientes: en una publica se entra directo y el panel no ensena la cola.';

revoke all on function public.editar_visibilidad_comunidad(uuid, boolean) from public, anon, authenticated;
grant execute on function public.editar_visibilidad_comunidad(uuid, boolean) to authenticated;

-- El cuerpo de 20261222235000. Su comentario no cambió.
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
  IF (SELECT vicino_guard.cuenta_suspendida()) THEN
    RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501';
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

revoke all on function public.nombrar_moderador_comunidad(uuid, uuid) from public, anon, authenticated;
grant execute on function public.nombrar_moderador_comunidad(uuid, uuid) to authenticated;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261229001500';
NOTIFY pgrst, 'reload schema';

COMMIT;
