-- Guardadas personales de comunidades. La tabla no se concede a clientes.
-- Las lecturas vuelven a verificar la visibilidad vigente de cada publicacion.
create table public.community_post_saves (
  user_id uuid not null references public.profiles(id) on delete cascade,
  post_id uuid not null references public.community_posts(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, post_id)
);
create index idx_community_post_saves_page
  on public.community_post_saves (user_id, created_at desc, post_id desc);
create index idx_community_post_saves_post
  on public.community_post_saves (post_id);

alter table public.community_post_saves enable row level security;
revoke all on public.community_post_saves from public, anon, authenticated;
comment on table public.community_post_saves is
  'Guardadas privadas por cuenta, sin acceso REST. Solo las RPC personales leen o modifican estas filas.';

-- El muro publico exige ademas no tener bloqueo con el mando si no se es
-- miembro. Un veto impide recuperar las guardadas de esa comunidad.
create function vicino_guard.publicacion_guardable(p_post_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $function$
  select (select auth.uid()) is not null
    and not (select vicino_guard.cuenta_suspendida())
    and public.puedo_ver_publicacion(p_post_id)
    and exists (
      select 1
        from public.community_posts p
        join public.communities c on c.id = p.community_id
       where p.id = p_post_id
         and p.parent_post_id is null
         and (public.es_miembro_de_comunidad(c.id)
              or c.owner_id is null
              or not public.hay_bloqueo_con(c.owner_id))
         and not exists (
           select 1 from public.community_bans b
            where b.community_id = c.id and b.user_id = (select auth.uid())
         )
    );
$function$;
revoke all on function vicino_guard.publicacion_guardable(uuid) from public, anon, authenticated;

-- El indicador de guardada no revela filas de otras cuentas. Los flags de
-- permisos corresponden a eliminar_publicacion_comunidad y alternar_like_publicacion.
create function vicino_guard.metadatos_publicacion(p_post_id uuid, p_community_id uuid)
returns table (guardada boolean, puedo_moderar boolean, puedo_reaccionar boolean, puedo_guardar boolean)
language sql stable security definer set search_path = ''
as $function$
  select permitido.guardar and exists (
           select 1 from public.community_post_saves s
            where s.user_id = (select auth.uid()) and s.post_id = p_post_id
         ),
         (select auth.uid()) is not null and (
          public.es_moderador_de_comunidad(p_community_id)
          or public.has_role((select auth.uid()), 'admin'::public.app_role)
          or public.has_role((select auth.uid()), 'moderator'::public.app_role)),
         ((select auth.uid()) is not null
          and not (select vicino_guard.cuenta_suspendida())
          and public.es_miembro_de_comunidad(p_community_id)
          and public.puedo_ver_publicacion(p_post_id)),
         permitido.guardar
    from (select vicino_guard.publicacion_guardable(p_post_id) as guardar) permitido;
$function$;
revoke all on function vicino_guard.metadatos_publicacion(uuid, uuid) from public, anon, authenticated;

create function public.establecer_publicacion_guardada(p_post_id uuid, p_guardada boolean)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $function$
declare
  v_user uuid := (select auth.uid());
begin
  if v_user is null then
    raise exception 'Necesitas iniciar sesion.' using errcode = '42501';
  end if;
  if p_post_id is null or p_guardada is null then
    raise exception 'Faltan datos.' using errcode = '22023';
  end if;
  -- Serializa los estados deseados opuestos de la misma persona/publicacion.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'comunidad:guardar:' || v_user::text || ':' || p_post_id::text, 0));
  -- Quitar una guardada propia siempre funciona, incluso tras perder acceso.
  -- No revela si existe una publicacion ajena.
  if not p_guardada then
    delete from public.community_post_saves s
      where s.user_id = v_user and s.post_id = p_post_id;
    return jsonb_build_object('guardada', false);
  end if;
  if (select vicino_guard.cuenta_suspendida()) then
    raise exception 'Tu cuenta esta suspendida.' using errcode = '42501';
  end if;
  if not vicino_guard.publicacion_guardable(p_post_id) then
    raise exception 'Esa publicacion ya no esta disponible.' using errcode = 'P0002';
  end if;
  insert into public.community_post_saves (user_id, post_id)
    values (v_user, p_post_id)
    on conflict (user_id, post_id) do nothing;
  return jsonb_build_object('guardada', true);
end;
$function$;
revoke all on function public.establecer_publicacion_guardada(uuid, boolean) from public, anon, authenticated;
grant execute on function public.establecer_publicacion_guardada(uuid, boolean) to authenticated;

create function public.total_publicaciones_guardadas()
returns integer
language sql stable security definer set search_path = ''
as $function$
  select count(*)::integer from public.community_post_saves s
   where s.user_id = (select auth.uid())
     and vicino_guard.publicacion_guardable(s.post_id);
$function$;
revoke all on function public.total_publicaciones_guardadas() from public, anon, authenticated;
grant execute on function public.total_publicaciones_guardadas() to authenticated;

create function public.publicaciones_guardadas(
  cursor_time timestamptz default null,
  cursor_id uuid default null,
  result_limit integer default 30
)
returns table (
  id uuid, community_id uuid, community_nombre text, community_es_privada boolean,
  author_id uuid, author_nombre text, author_foto text, author_trust_level text,
  cuerpo text, imagenes text[], created_at timestamptz,
  likes_count integer, comentarios_count integer, le_di_like boolean,
  guardada boolean, puedo_moderar boolean, puedo_reaccionar boolean, puedo_guardar boolean,
  guardada_at timestamptz
)
language plpgsql stable security definer set search_path = ''
as $function$
begin
  if (select auth.uid()) is null then
    return;
  end if;
  if (cursor_time is null) <> (cursor_id is null) then
    raise exception 'cursor_time y cursor_id se mandan juntos o no se mandan'
      using errcode = '22023';
  end if;
  return query
  select p.id, p.community_id, c.nombre, c.es_privada,
         p.author_id,
         public.profile_public_name(au.nombre, au.es_vendedor, au.seller_type, au.nombre_negocio),
         au.foto, au.trust_level::text, p.cuerpo, p.imagenes, p.created_at,
         p.likes_count, p.comentarios_count, (l.user_id is not null),
         meta.guardada, meta.puedo_moderar, meta.puedo_reaccionar, meta.puedo_guardar, s.created_at
    from (
      select x.post_id, x.created_at
        from public.community_post_saves x
       where x.user_id = (select auth.uid())
         and (cursor_time is null or (x.created_at, x.post_id) < (cursor_time, cursor_id))
         and vicino_guard.publicacion_guardable(x.post_id)
       order by x.created_at desc, x.post_id desc
       limit least(greatest(coalesce(result_limit, 30), 1), public.comunidades_limite('pagina_muro'))
    ) s
    join public.community_posts p on p.id = s.post_id
    join public.communities c on c.id = p.community_id
    join public.profiles au on au.id = p.author_id
    left join public.community_post_likes l on l.post_id = p.id and l.user_id = (select auth.uid())
    cross join lateral vicino_guard.metadatos_publicacion(p.id, p.community_id) meta
   order by s.created_at desc, s.post_id desc;
end;
$function$;
revoke all on function public.publicaciones_guardadas(timestamptz, uuid, integer) from public, anon, authenticated;
grant execute on function public.publicaciones_guardadas(timestamptz, uuid, integer) to authenticated;

-- Las tres lecturas de tarjetas conservan sus filtros, identidad publica,
-- paginacion y autorizacion. Solo anexamos los tres estados de cada tarjeta.
drop function public.feed_muro_comunidad(uuid, timestamptz, uuid, integer);
create function public.feed_muro_comunidad(
  p_community_id uuid,
  cursor_time    timestamp with time zone default null::timestamp with time zone,
  cursor_id      uuid                     default null::uuid,
  result_limit   integer                  default 30
)
returns table (
  id uuid, community_id uuid, community_nombre text, community_es_privada boolean,
  author_id uuid, author_nombre text, author_foto text, author_trust_level text,
  cuerpo text, imagenes text[], created_at timestamp with time zone,
  likes_count integer, comentarios_count integer, le_di_like boolean,
  guardada boolean, puedo_moderar boolean, puedo_reaccionar boolean, puedo_guardar boolean
)
language plpgsql
stable security definer
set search_path to ''
as $function$
DECLARE
  v_viewer  UUID;
  v_limite  INT;
  v_nombre  TEXT;
  v_privada BOOLEAN;
  v_owner   UUID;
  v_miembro BOOLEAN;
  v_vetados UUID[];
BEGIN
  v_viewer := (SELECT auth.uid());

  IF (cursor_time IS NULL) <> (cursor_id IS NULL) THEN
    RAISE EXCEPTION 'cursor_time y cursor_id se mandan juntos o no se mandan'
      USING ERRCODE = '22023';
  END IF;

  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;

  SELECT c.nombre, c.es_privada, c.owner_id INTO v_nombre, v_privada, v_owner
    FROM public.communities c
   WHERE c.id = p_community_id
     AND c.is_hidden = FALSE
     AND c.archived_at IS NULL;
  IF v_nombre IS NULL THEN
    RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  v_miembro := public.es_miembro_de_comunidad(p_community_id);

  -- Privada: un NO miembro recibe un 42501 explicito, no una lista vacia (la
  -- pantalla pinta la silueta difuminada a partir de es_privada, no de este
  -- error). Publica: se lee sin pertenecer, salvo bloqueo con quien manda.
  IF NOT v_miembro THEN
    IF v_privada THEN
      RAISE EXCEPTION 'Solicita unirte a la comunidad para ver su muro.' USING ERRCODE = '42501';
    END IF;
    IF v_owner IS NOT NULL AND public.hay_bloqueo_con(v_owner) THEN
      RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  v_limite := LEAST(GREATEST(COALESCE(result_limit, 30), 1),
                    public.comunidades_limite('pagina_muro'));

  SELECT COALESCE(array_agg(DISTINCT u), ARRAY[]::UUID[]) INTO v_vetados
    FROM (
      SELECT ub.blocked_id AS u FROM public.user_blocks ub WHERE ub.blocker_id = v_viewer
      UNION ALL
      SELECT ub.blocker_id     FROM public.user_blocks ub WHERE ub.blocked_id = v_viewer
    ) x;

  RETURN QUERY
  SELECT k.id, p_community_id, v_nombre, v_privada,
         k.author_id, public.profile_public_name(au.nombre, au.es_vendedor, au.seller_type, au.nombre_negocio), au.foto, au.trust_level::TEXT,
         k.cuerpo, k.imagenes, k.created_at,
         k.likes_count, k.comentarios_count,
         (l.user_id IS NOT NULL),
         meta.guardada, meta.puedo_moderar, meta.puedo_reaccionar, meta.puedo_guardar
    FROM (
      SELECT p.id, p.author_id, p.cuerpo, p.imagenes, p.created_at,
             p.likes_count, p.comentarios_count
        FROM public.community_posts p
       WHERE p.community_id   = p_community_id
         AND p.parent_post_id IS NULL
         AND p.is_hidden      = FALSE
         AND p.author_id <> ALL (v_vetados)
         AND NOT EXISTS (SELECT 1 FROM public.profiles pf
                          WHERE pf.id = p.author_id AND pf.is_hidden)
         AND (cursor_time IS NULL
              OR (p.created_at, p.id) < (cursor_time, cursor_id))
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT v_limite
    ) k
    JOIN public.profiles au ON au.id = k.author_id
    LEFT JOIN public.community_post_likes l
           ON l.post_id = k.id AND l.user_id = v_viewer
    CROSS JOIN LATERAL vicino_guard.metadatos_publicacion(k.id, p_community_id) meta
   ORDER BY k.created_at DESC, k.id DESC;
END;
$function$;
comment on function public.feed_muro_comunidad(uuid, timestamp with time zone, uuid, integer) is
  'Muro de una comunidad. Forma de fila IDENTICA a feed_comunidades_explorar, imagenes incluida y en la misma posicion: el cliente declara UN solo tipo a partir de este RETURNS y pinta las dos pestanas con el. Publica: se lee sin pertenecer (decision 3). Privada: un no miembro recibe 42501 explicito, no una lista vacia. Un no miembro con bloqueo con quien manda recibe P0002, igual que si no existiera. Desde 20260916140000 devuelve imagenes (rutas del bucket community-media: el servidor firma al pintar). Incluye la guardada y los permisos de tarjeta de quien consulta.';
revoke all on function public.feed_muro_comunidad(uuid, timestamptz, uuid, integer) from public, anon, authenticated;
grant execute on function public.feed_muro_comunidad(uuid, timestamptz, uuid, integer) to authenticated;

drop function public.feed_comunidades_explorar(timestamptz, uuid, integer);
create function public.feed_comunidades_explorar(
  cursor_time  timestamp with time zone default null::timestamp with time zone,
  cursor_id    uuid                     default null::uuid,
  result_limit integer                  default 30
)
returns table (
  id uuid, community_id uuid, community_nombre text, community_es_privada boolean,
  author_id uuid, author_nombre text, author_foto text, author_trust_level text,
  cuerpo text, imagenes text[], created_at timestamp with time zone,
  likes_count integer, comentarios_count integer, le_di_like boolean,
  guardada boolean, puedo_moderar boolean, puedo_reaccionar boolean, puedo_guardar boolean
)
language plpgsql
stable security definer
set search_path to ''
as $function$
DECLARE
  v_viewer  UUID;
  v_limite  INT;
  v_vetados UUID[];
BEGIN
  IF (cursor_time IS NULL) <> (cursor_id IS NULL) THEN
    RAISE EXCEPTION 'cursor_time y cursor_id se mandan juntos o no se mandan'
      USING ERRCODE = '22023';
  END IF;

  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN RETURN; END IF;

  v_limite := LEAST(GREATEST(COALESCE(result_limit, 30), 1),
                    public.comunidades_limite('pagina_muro'));

  SELECT COALESCE(array_agg(DISTINCT u), ARRAY[]::UUID[]) INTO v_vetados
    FROM (
      SELECT ub.blocked_id AS u FROM public.user_blocks ub WHERE ub.blocker_id = v_viewer
      UNION ALL
      SELECT ub.blocker_id     FROM public.user_blocks ub WHERE ub.blocked_id = v_viewer
    ) x;

  RETURN QUERY
  WITH candidatas AS (
    SELECT p.p_id, p.p_created
      FROM public.community_members m
      JOIN public.communities c
        ON c.id = m.community_id
       AND c.is_hidden = FALSE
       AND c.archived_at IS NULL
      CROSS JOIN LATERAL (
        SELECT cp.id AS p_id, cp.created_at AS p_created
          FROM public.community_posts cp
         WHERE cp.community_id   = m.community_id
           AND cp.parent_post_id IS NULL
           AND cp.is_hidden      = FALSE
           AND cp.author_id <> ALL (v_vetados)
           AND NOT EXISTS (SELECT 1 FROM public.profiles pf
                            WHERE pf.id = cp.author_id AND pf.is_hidden)
           AND (cursor_time IS NULL
                OR (cp.created_at, cp.id) < (cursor_time, cursor_id))
         ORDER BY cp.created_at DESC, cp.id DESC
         LIMIT v_limite
      ) p
     WHERE m.user_id = v_viewer
       AND m.left_at IS NULL
  ),
  pagina AS MATERIALIZED (
    SELECT k.p_id, k.p_created FROM candidatas k
     ORDER BY k.p_created DESC, k.p_id DESC
     LIMIT v_limite
  )
  SELECT p.id, p.community_id, c.nombre, c.es_privada,
         p.author_id, public.profile_public_name(au.nombre, au.es_vendedor, au.seller_type, au.nombre_negocio), au.foto,
         au.trust_level::TEXT,
         p.cuerpo, p.imagenes, p.created_at,
         p.likes_count, p.comentarios_count,
         (l.user_id IS NOT NULL),
         meta.guardada, meta.puedo_moderar, meta.puedo_reaccionar, meta.puedo_guardar
    FROM pagina g
    JOIN public.community_posts p ON p.id = g.p_id
    JOIN public.communities c ON c.id = p.community_id
    JOIN public.profiles au ON au.id = p.author_id
    LEFT JOIN public.community_post_likes l
           ON l.post_id = p.id AND l.user_id = v_viewer
    CROSS JOIN LATERAL vicino_guard.metadatos_publicacion(p.id, p.community_id) meta
   ORDER BY p.created_at DESC, p.id DESC;
END;
$function$;
comment on function public.feed_comunidades_explorar(timestamp with time zone, uuid, integer) is
  'Muro unificado de todas mis comunidades. Fan-out CROSS JOIN LATERAL acotado a membresias x limite (600 tuplas). Devuelve community_es_privada y, desde 20260916140000, imagenes, para que la fila siga siendo identica a la de feed_muro_comunidad: el cliente pinta las dos pestanas con un solo tipo. Incluye la guardada y los permisos de tarjeta de quien consulta.';
revoke all on function public.feed_comunidades_explorar(timestamptz, uuid, integer) from public, anon, authenticated;
grant execute on function public.feed_comunidades_explorar(timestamptz, uuid, integer) to authenticated;

drop function public.publicaciones_fijadas_de_comunidad(uuid);
create function public.publicaciones_fijadas_de_comunidad(p_community_id uuid)
returns table (
  id uuid, community_id uuid, community_nombre text, community_es_privada boolean,
  author_id uuid, author_nombre text, author_foto text, author_trust_level text,
  cuerpo text, imagenes text[], created_at timestamp with time zone,
  likes_count integer, comentarios_count integer, le_di_like boolean,
  guardada boolean, puedo_moderar boolean, puedo_reaccionar boolean, puedo_guardar boolean,
  fijada_at timestamp with time zone
)
language sql
stable security definer
set search_path to ''
as $function$
  select p.id, p.community_id, c.nombre, c.es_privada,
         p.author_id,
         public.profile_public_name(au.nombre, au.es_vendedor, au.seller_type, au.nombre_negocio),
         au.foto, au.trust_level::text,
         p.cuerpo, p.imagenes, p.created_at,
         p.likes_count, p.comentarios_count,
         (l.user_id is not null),
         meta.guardada, meta.puedo_moderar, meta.puedo_reaccionar, meta.puedo_guardar,
         x.created_at
    from public.community_post_pins x
    join public.community_posts p on p.id = x.post_id
    join public.communities c     on c.id = p.community_id
    join public.profiles au       on au.id = p.author_id
    left join public.community_post_likes l
           on l.post_id = p.id and l.user_id = (select auth.uid())
    cross join lateral vicino_guard.metadatos_publicacion(p.id, p.community_id) meta
   where x.community_id = p_community_id
     and p.parent_post_id is null
     and public.puedo_ver_publicacion(p.id)
     and (public.es_miembro_de_comunidad(c.id)
          or c.owner_id is null
          or not public.hay_bloqueo_con(c.owner_id))
   order by x.created_at desc, p.id desc
   limit public.comunidades_limite('fijadas');
$function$;
comment on function public.publicaciones_fijadas_de_comunidad(uuid) is
  'Las publicaciones fijadas de una comunidad: las columnas de feed_muro_comunidad en el mismo orden mas fijada_at. Cada fila pasa por puedo_ver_publicacion y por el bloqueo con el propietario para visitantes, como el muro. author_nombre con profile_public_name. A lo mas comunidades_limite(''fijadas'') filas, por fijada_at descendente. Nunca devuelve quien fijo. Incluye la guardada y los permisos de tarjeta de quien consulta.';
revoke all on function public.publicaciones_fijadas_de_comunidad(uuid) from public, anon, authenticated;
grant execute on function public.publicaciones_fijadas_de_comunidad(uuid) to authenticated;

notify pgrst, 'reload schema';
