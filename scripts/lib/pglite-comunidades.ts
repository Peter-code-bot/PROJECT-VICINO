/**
 * Arnes PGlite de comunidades.
 *
 * Carga en PGlite las definiciones REALES de las funciones y triggers de
 * comunidades, sacadas del texto de las migraciones, sobre tablas escritas a
 * mano con el DDL vigente. Las pruebas SQL de comunidades se escriben encima.
 *
 * Antes de fiarse de una prueba hecha con este arnes:
 *
 * - De cada funcion se carga la ULTIMA `create [or replace] function` entre
 *   todos los archivos de ARCHIVOS_FUENTE, en ese orden, con sus comentarios:
 *   el md5 del cuerpo es el de la base real (lo comparan los DO $freno$).
 * - 20261003213000 (tienda) reescribio en produccion, con un bloque DO
 *   (pg_get_functiondef + regexp_replace), feed_muro_comunidad,
 *   notificar_comentario_de_comunidad y solicitar_union_comunidad: cambio
 *   `alias.nombre` por `public.profile_public_name(alias.nombre, ...)`. Ese
 *   cambio no esta escrito como `create function`, asi que aqui esas tres se
 *   cargan en su version previa. Solo cambia el nombre del autor: aqui sale
 *   profiles.nombre aunque la persona tenga tienda.
 * - has_role es la del repo (20260320000002 + el search_path de
 *   20260425000001), sin la guarda contra enumeracion que tiene produccion.
 *   Para has_role(auth.uid(), ...) responde lo mismo.
 * - Sin PostGIS: geography es un dominio sobre point, como en
 *   test-community-identity-sql.ts (distancia = grados * 111 km). Por eso no
 *   se carga comunidad_normaliza ni los CHECK de rejilla, y nuevaComunidad
 *   escribe nombre_norm y celda a mano.
 * - Sin las tablas de reportes: no se carga publicacion_cierra_sus_reportes.
 * - delete_user_data se carga con las tablas del marketplace que toca, pero
 *   reducidas a las columnas que lee y escribe, sin FK ni RLS: estan para que
 *   el borrado de cuenta corra, no para probar el marketplace.
 * - profiles y user_roles no tienen grants para anon ni authenticated: las
 *   funciones de comunidades las leen como SECURITY DEFINER.
 * - Solo los indices unicos (cambian el comportamiento); ninguno de
 *   rendimiento.
 * - Como en Supabase: zona UTC, service_role con BYPASSRLS y todo lo de
 *   public, y lo que se crea despues de la base (las migraciones de
 *   organizadores, de indices y cursores y de al eliminar) nace con
 *   privilegios para anon y authenticated hasta que la migracion los revoque.
 * - En PGlite session_user siempre es postgres: las guardas que miran
 *   session_user (la de delete_user_data) aqui siempre pasan.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const CARPETA_MIGRACIONES = "supabase/migrations";

/** Archivos de supabase/migrations de donde salen funciones y triggers. */
export const ARCHIVOS_FUENTE: readonly string[] = [
  "20260912100000_bloqueo_bidireccional_desde_helper.sql",
  "20260912120000_suspension_impide_escribir.sql",
  "20260912200000_comunidades_base.sql",
  "20260912220000_comunidades_moderacion.sql",
  "20260912230000_comunidades_visibilidad_solicitudes_moderadores_centro.sql",
  "20260912240000_comunidades_correcciones.sql",
  "20260916140000_comunidades_sin_limites_y_con_imagenes.sql",
  "20261003213000_identidad_publica_modo_tienda.sql",
  "20261014054500_comunidades_categorias_foto.sql",
];

/** has_role no vive en ARCHIVOS_FUENTE: es la del repo. */
const FUENTE_HAS_ROLE = "20260320000002_profiles.sql";

export const FUNCIONES_REALES: readonly string[] = [
  "vicino_guard.bloqueados_conmigo",
  "vicino_guard.cuenta_suspendida",
  "public.profile_public_name",
  "public.es_miembro_de_comunidad",
  "public.mis_comunidades_ids",
  "public.es_moderador_de_comunidad",
  "public.hay_bloqueo_con",
  "public.autor_vetado_para_mi",
  "public.comunidad_bloqueo_con_mando",
  "public.solicitud_aceptada_vigente",
  "public.comunidad_notifica",
  "public.comunidades_limite",
  "public.comunidades_publicas_ids",
  "public.puedo_ver_publicacion",
  "public.community_post_imagenes_validas",
  "public.comunidad_traspasa_mando",
  // Funciones de los triggers.
  "public.comunidad_cuenta_miembros",
  "public.comunidad_releva_mando",
  "public.publicacion_nace_limpia",
  "public.publicacion_cuenta",
  "public.publicacion_cuenta_likes",
  "public.notificar_comentario_de_comunidad",
  "public.bloqueo_cancela_solicitudes_union",
  // Puertas y lecturas.
  "public.alternar_membresia_comunidad",
  "public.solicitar_union_comunidad",
  "public.resolver_solicitud_union",
  "public.nombrar_moderador_comunidad",
  "public.quitar_moderador_comunidad",
  "public.archivar_comunidad",
  "public.editar_visibilidad_comunidad",
  "public.mis_solicitudes_union",
  "public.publicar_en_comunidad",
  "public.eliminar_publicacion_comunidad",
  "public.feed_muro_comunidad",
  "public.feed_comunidades_explorar",
  "public.descubrir_comunidades",
  "public.detalle_comunidad",
  "public.delete_user_data",
];

export const TRIGGERS_REALES: readonly string[] = [
  "comunidad_cuenta_miembros",
  "comunidad_releva_mando",
  "publicacion_nace_limpia",
  "publicacion_cuenta",
  "publicacion_cuenta_likes",
  "notificar_comentario_de_comunidad",
  "bloqueo_cancela_solicitudes_union",
];

export const MIGRACION_ORGANIZADORES =
  "supabase/migrations/20261214120000_comunidades_organizadores.sql";
export const MIGRACION_INDICES_Y_CURSORES =
  "supabase/migrations/20261221234500_comunidades_indices_y_cursores.sql";
export const MIGRACION_AL_ELIMINAR =
  "supabase/migrations/20261222235000_comunidades_al_eliminar.sql";
export const MIGRACION_PUBLICAR_UNA_VEZ =
  "supabase/migrations/20261223180000_comunidades_publicar_una_vez.sql";
export const MIGRACION_EVENTOS_AL_CERRAR =
  "supabase/migrations/20261223190000_comunidades_eventos_al_cerrar.sql";
export const MIGRACION_INVITACION_PIDE_APROBACION =
  "supabase/migrations/20261227000400_comunidades_invitacion_pide_aprobacion.sql";
export const MIGRACION_AVISO_AL_CERRAR_CORTO =
  "supabase/migrations/20261227000500_comunidades_aviso_al_cerrar_corto.sql";
export const MIGRACION_EVENTOS_DOS_ORGANIZADORES =
  "supabase/migrations/20261227001100_comunidades_eventos_dos_organizadores.sql";
export const MIGRACION_BUSCAR_Y_MANDO =
  "supabase/migrations/20261229001500_comunidades_buscar_y_mando.sql";

type RolDeSesion = "authenticated" | "anon" | "service_role";
const ROLES_DE_SESION: readonly RolDeSesion[] = ["authenticated", "anon", "service_role"];

/**
 * Quien ejecuta cada funcion en produccion (los GRANT de las migraciones). La
 * que no aparece no la ejecuta nadie: solo se llama desde SECURITY DEFINER o
 * desde un trigger. service_role ejecuta ademas todo lo de public, como con
 * los privilegios por omision de Supabase.
 */
const EJECUTAN: Readonly<Record<string, readonly RolDeSesion[]>> = {
  "vicino_guard.bloqueados_conmigo": ["anon", "authenticated"],
  "vicino_guard.cuenta_suspendida": ["anon", "authenticated"],
  "public.profile_public_name": ["anon", "authenticated"],
  "public.es_miembro_de_comunidad": ["authenticated"],
  "public.mis_comunidades_ids": ["authenticated"],
  "public.es_moderador_de_comunidad": ["authenticated"],
  "public.autor_vetado_para_mi": ["authenticated"],
  "public.comunidades_limite": ["authenticated"],
  "public.comunidades_publicas_ids": ["authenticated"],
  "public.puedo_ver_publicacion": ["authenticated"],
  "public.community_post_imagenes_validas": ["authenticated"],
  "public.alternar_membresia_comunidad": ["authenticated"],
  "public.solicitar_union_comunidad": ["authenticated"],
  "public.resolver_solicitud_union": ["authenticated"],
  "public.nombrar_moderador_comunidad": ["authenticated"],
  "public.quitar_moderador_comunidad": ["authenticated"],
  "public.archivar_comunidad": ["authenticated"],
  "public.editar_visibilidad_comunidad": ["authenticated"],
  "public.mis_solicitudes_union": ["authenticated"],
  "public.publicar_en_comunidad": ["authenticated"],
  "public.eliminar_publicacion_comunidad": ["authenticated"],
  "public.feed_muro_comunidad": ["authenticated"],
  "public.feed_comunidades_explorar": ["authenticated"],
  "public.descubrir_comunidades": ["authenticated"],
  "public.detalle_comunidad": ["authenticated"],
};

// ---------------------------------------------------------------------------
// Extractores
// ---------------------------------------------------------------------------

/** Cambia cada linea que empieza con `--` por lo que diga `por` (se conservan los saltos). */
function cambiarComentarios(sql: string, por: (linea: string) => string): string {
  return sql
    .split("\n")
    .map((linea) => (linea.trimStart().startsWith("--") ? por(linea) : linea))
    .join("\n");
}
/** Las lineas que empiezan con `--` quedan en blanco. */
const sinComentarios = (sql: string): string => cambiarComentarios(sql, () => "");
/** Las lineas que empiezan con `--`, tapadas con espacios: cada caracter sigue en su posicion. */
const conComentariosTapados = (sql: string): string => cambiarComentarios(sql, (linea) => " ".repeat(linea.length));

function escapar(texto: string): string {
  return texto.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Indice donde empieza (sin la sangria) la ultima coincidencia, o null. */
function ultimoInicio(texto: string, patron: RegExp): number | null {
  let inicio: number | null = null;
  for (const m of texto.matchAll(patron)) {
    inicio = (m.index ?? 0) + (m[0].length - m[0].trimStart().length);
  }
  return inicio;
}

/**
 * Fin (exclusivo) de la `create function` que empieza en `desde`: el `;` que
 * sigue al cierre de su dollar quote. Sin dollar quote antes del primer `;`,
 * ese `;`.
 */
function finDeFuncion(texto: string, desde: number): number | null {
  const puntoYComa = texto.indexOf(";", desde);
  const apertura = /\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$/g;
  apertura.lastIndex = desde;
  const m = apertura.exec(texto);
  if (!m || (puntoYComa !== -1 && puntoYComa < m.index)) {
    return puntoYComa === -1 ? null : puntoYComa + 1;
  }
  const cierre = texto.indexOf(m[0], m.index + m[0].length);
  if (cierre === -1) return null;
  const fin = texto.indexOf(";", cierre + m[0].length);
  return fin === -1 ? null : fin + 1;
}

/**
 * La ULTIMA `create [or replace] function <nombre>(` del texto, hasta el
 * cierre de su dollar quote y el `;`, tal cual esta escrita. Al buscarla
 * ignora las lineas que empiezan con `--`. `nombre` va con esquema (si no,
 * lanza); con `public.` tambien encuentra la definicion sin esquema. null si
 * no esta.
 */
export function extraerFuncionTalCual(sql: string, nombre: string): string | null {
  const partes = /^([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)$/i.exec(nombre);
  if (!partes?.[1] || !partes[2]) {
    throw new Error(`extraerFuncion: "${nombre}" debe ir como esquema.funcion`);
  }
  const [, esquema, funcion] = partes;
  const prefijo =
    esquema.toLowerCase() === "public"
      ? String.raw`(?:public\s*\.\s*)?`
      : String.raw`${escapar(esquema)}\s*\.\s*`;
  const patron = new RegExp(
    String.raw`^[ \t]*create\s+(?:or\s+replace\s+)?function\s+${prefijo}${escapar(funcion)}\s*\(`,
    "gim",
  );
  const texto = conComentariosTapados(sql);
  const inicio = ultimoInicio(texto, patron);
  if (inicio === null) return null;
  const fin = finDeFuncion(texto, inicio);
  if (fin === null) throw new Error(`extraerFuncion: la definicion de ${nombre} no cierra`);
  return sql.slice(inicio, fin);
}

/** extraerFuncionTalCual con las lineas de comentario en blanco. */
export function extraerFuncion(sql: string, nombre: string): string | null {
  const definicion = extraerFuncionTalCual(sql, nombre);
  return definicion === null ? null : sinComentarios(definicion);
}

/** La ultima `create trigger <nombre>` del texto, hasta su `;`. null si no esta. */
export function extraerTrigger(sql: string, nombre: string): string | null {
  if (!/^[a-z_][a-z0-9_]*$/i.test(nombre)) {
    throw new Error(`extraerTrigger: "${nombre}" no es un nombre de trigger`);
  }
  const patron = new RegExp(
    String.raw`^[ \t]*create\s+(?:or\s+replace\s+)?trigger\s+${escapar(nombre)}(?=\s)`,
    "gim",
  );
  const texto = sinComentarios(sql);
  const inicio = ultimoInicio(texto, patron);
  if (inicio === null) return null;
  const fin = texto.indexOf(";", inicio);
  if (fin === -1) throw new Error(`extraerTrigger: el trigger ${nombre} no cierra`);
  return texto.slice(inicio, fin + 1);
}

// ---------------------------------------------------------------------------
// Base
// ---------------------------------------------------------------------------

/** Sube desde el directorio actual hasta el que tiene supabase/migrations. */
function raizDelRepo(): string {
  let dir = process.cwd();
  while (!existsSync(join(dir, CARPETA_MIGRACIONES))) {
    const padre = dirname(dir);
    if (padre === dir) throw new Error(`No encontre ${CARPETA_MIGRACIONES} desde ${process.cwd()}`);
    dir = padre;
  }
  return dir;
}

function leerMigracion(raiz: string, archivo: string): Promise<string> {
  return readFile(join(raiz, CARPETA_MIGRACIONES, archivo), "utf8");
}

/** La ultima definicion entre todas las fuentes (la del archivo mas nuevo). */
function ultimaDefinicion(
  fuentes: readonly string[],
  nombre: string,
  extraer: (sql: string, nombre: string) => string | null,
): string {
  for (let i = fuentes.length - 1; i >= 0; i--) {
    const definicion = extraer(fuentes[i] ?? "", nombre);
    if (definicion !== null) return definicion;
  }
  throw new Error(`No encontre ${nombre} en ARCHIVOS_FUENTE`);
}

const SQL_ENTORNO = `
-- Como Supabase: la base corre en UTC, no en la zona de la maquina.
set timezone to 'UTC';
create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;
create schema auth;
create schema storage;
create schema vicino_guard;
revoke create on schema vicino_guard from public;
grant usage on schema auth, storage to anon, authenticated, service_role;
grant usage on schema vicino_guard to anon, authenticated;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant execute on function auth.uid() to anon, authenticated, service_role;

create domain public.geometry as point;
create domain public.geography as point;
create function public.st_makepoint(float8, float8) returns public.geometry immutable language sql
  as $$ select point($1, $2)::public.geometry $$;
create function public.st_setsrid(public.geometry, integer) returns public.geometry immutable language sql
  as $$ select $1 $$;
create function public.st_x(public.geometry) returns float8 immutable language sql
  as $$ select ($1::point)[0] $$;
create function public.st_y(public.geometry) returns float8 immutable language sql
  as $$ select ($1::point)[1] $$;
create function public.st_distance(public.geography, public.geography) returns float8 immutable language sql
  as $$ select ($1::point <-> $2::point) * 111000 $$;
create function public.st_dwithin(public.geography, public.geography, float8) returns boolean immutable language sql
  as $$ select public.st_distance($1, $2) <= $3 $$;

create type public.app_role as enum ('admin', 'moderator', 'user');
create type public.trust_level as enum ('nuevo', 'verificado', 'confiable', 'estrella', 'elite');
`;

const SQL_TABLAS = String.raw`
create table public.profiles (
  id             uuid primary key references auth.users(id) on delete cascade,
  nombre         text not null default '',
  foto           text,
  trust_level    public.trust_level default 'nuevo',
  is_hidden      boolean not null default false,
  es_vendedor    boolean default false,
  seller_type    text default 'casual',
  nombre_negocio text,
  username       text not null constraint profiles_username_formato check (username ~ '^[A-Za-z0-9_]{3,30}$')
);
create unique index profiles_username_lower_key on public.profiles (lower(username));
alter table public.profiles enable row level security;

create table public.user_roles (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users(id) on delete cascade,
  role       public.app_role not null default 'user',
  created_at timestamptz default now(),
  unique (user_id, role)
);
alter table public.user_roles enable row level security;

create table public.user_blocks (
  id         uuid primary key default gen_random_uuid(),
  blocker_id uuid not null references auth.users(id) on delete cascade,
  blocked_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);
alter table public.user_blocks enable row level security;
create policy users_manage_own_blocks on public.user_blocks for all to authenticated
  using ((select auth.uid()) = blocker_id) with check ((select auth.uid()) = blocker_id);
grant select, insert, delete on public.user_blocks to authenticated;

create table public.notifications (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles(id) on delete cascade,
  tipo       text not null,
  titulo     text not null,
  mensaje    text not null,
  data       jsonb default '{}',
  leida      boolean default false,
  push_sent  boolean default false,
  created_at timestamptz default now()
);
alter table public.notifications enable row level security;
create policy "Users can view own notifications" on public.notifications
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users can update own notifications" on public.notifications
  for update to authenticated using ((select auth.uid()) = user_id);
grant select, update (leida) on public.notifications to authenticated;

create table public.community_categories (
  id                 text primary key,
  nombre             text not null,
  source_category_id uuid unique,
  activo             boolean not null default true,
  check ((id = 'comunidad-vecinal' and source_category_id is null) or source_category_id is not null)
);
alter table public.community_categories enable row level security;
grant select on public.community_categories to anon, authenticated;
create policy community_categories_read on public.community_categories
  for select to anon, authenticated using (activo);
insert into public.community_categories (id, nombre, source_category_id)
  values ('otros', 'Otros', gen_random_uuid());
insert into public.community_categories (id, nombre) values ('comunidad-vecinal', 'Comunidad vecinal');

create table public.communities (
  id                    uuid primary key default gen_random_uuid(),
  nombre                text not null,
  nombre_norm           text not null default '',
  celda                 text not null default '',
  descripcion           text,
  owner_id              uuid references public.profiles(id) on delete set null,
  centro                public.geography not null,
  is_hidden             boolean not null default false,
  archived_at           timestamptz,
  miembros_count        integer not null default 0,
  publicaciones_count   integer not null default 0,
  ultima_publicacion_at timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  fundador_id           uuid references public.profiles(id) on delete set null,
  es_privada            boolean not null default false,
  centro_fundacion      public.geography,
  categoria_id          text not null default 'otros' references public.community_categories(id),
  foto_path             text,
  constraint communities_nombre_largo check (char_length(btrim(nombre)) between 3 and 40),
  constraint communities_nombre_una_linea check (position(chr(10) in nombre) = 0
     and position(chr(13) in nombre) = 0
     and position(chr(9)  in nombre) = 0),
  constraint communities_descripcion_larga check (descripcion is null or char_length(descripcion) <= 300),
  constraint communities_contadores_no_negativos check (miembros_count >= 0 and publicaciones_count >= 0),
  constraint communities_foto_path_valid check (
    foto_path is null or (length(foto_path) <= 512
      and foto_path ~ ('^' || id::text || '/[0-9a-f-]{36}/[0-9a-f-]{36}\.webp$')))
);
create unique index uq_communities_celda_nombre on public.communities (celda, nombre_norm)
  where archived_at is null;
alter table public.communities enable row level security;
revoke all on public.communities from public, anon, authenticated;
grant select (id, nombre, descripcion, is_hidden, archived_at,
              miembros_count, publicaciones_count, ultima_publicacion_at,
              created_at, updated_at)
  on public.communities to authenticated;
grant select (es_privada) on public.communities to authenticated;

create table public.community_members (
  community_id uuid not null references public.communities(id) on delete cascade,
  user_id      uuid not null references public.profiles(id)    on delete cascade,
  role         text not null default 'member',
  joined_at    timestamptz not null default now(),
  left_at      timestamptz,
  primary key (user_id, community_id),
  constraint community_members_role_valido check (role in ('member', 'moderator', 'owner'))
);
alter table public.community_members enable row level security;
revoke all on public.community_members from public, anon, authenticated;
grant select on public.community_members to authenticated;

create table public.community_posts (
  id                uuid primary key default gen_random_uuid(),
  community_id      uuid not null references public.communities(id) on delete cascade,
  author_id         uuid not null references public.profiles(id)    on delete cascade,
  parent_post_id    uuid,
  cuerpo            text not null,
  is_hidden         boolean not null default false,
  likes_count       integer not null default 0,
  comentarios_count integer not null default 0,
  created_at        timestamptz not null default now(),
  imagenes          text[] not null default (array[]::text[]),
  constraint community_posts_cuerpo_largo check (
    char_length(btrim(cuerpo)) <= 1500
    and (btrim(cuerpo) <> '' or coalesce(array_length(imagenes, 1), 0) > 0)),
  constraint community_posts_contadores_no_negativos check (likes_count >= 0 and comentarios_count >= 0),
  constraint community_posts_id_comunidad_key unique (id, community_id)
);
alter table public.community_posts add constraint community_posts_parent_fkey
  foreign key (parent_post_id, community_id)
  references public.community_posts (id, community_id) on delete cascade;
alter table public.community_posts enable row level security;
revoke all on public.community_posts from public, anon, authenticated;
grant select on public.community_posts to authenticated;

create table public.community_post_likes (
  post_id    uuid not null references public.community_posts(id) on delete cascade,
  user_id    uuid not null references public.profiles(id)        on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);
alter table public.community_post_likes enable row level security;
revoke all on public.community_post_likes from public, anon, authenticated;

create table public.community_post_quota (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  tipo       text not null,
  created_at timestamptz not null default now(),
  constraint community_post_quota_tipo_valido check (tipo in
    ('publicacion','comentario','reaccion','descripcion','solicitud','centro','moderador'))
);
alter table public.community_post_quota enable row level security;
revoke all on public.community_post_quota from public, anon, authenticated;
revoke all on sequence public.community_post_quota_id_seq from public, anon, authenticated;

create table public.community_join_requests (
  id           uuid primary key default gen_random_uuid(),
  community_id uuid not null references public.communities(id) on delete cascade,
  user_id      uuid not null references public.profiles(id)    on delete cascade,
  status       text not null default 'pendiente',
  mensaje      text,
  created_at   timestamptz not null default now(),
  resolved_at  timestamptz,
  resolved_by  uuid references public.profiles(id) on delete set null,
  constraint community_join_requests_status_valido
    check (status in ('pendiente','aceptada','rechazada','cancelada')),
  constraint community_join_requests_mensaje_largo
    check (mensaje is null or char_length(mensaje) <= 200)
);
create unique index uq_community_join_requests_pendiente
  on public.community_join_requests (community_id, user_id)
  where status = 'pendiente';
alter table public.community_join_requests enable row level security;
revoke all on public.community_join_requests from public, anon, authenticated;
grant select (id, community_id, user_id, status, mensaje, created_at, resolved_at)
  on public.community_join_requests to authenticated;

-- Marketplace: solo las columnas que toca delete_user_data (20260912230000,
-- 7.19), con su tipo real y sin restricciones. account_deletion_log va
-- entera: el INSERT del borrado usa sus valores por omision.
create table public.products_services (id uuid primary key default gen_random_uuid(), creador_id uuid);
create table public.chats (id uuid primary key default gen_random_uuid(), comprador_id uuid, vendedor_id uuid);
create table public.messages (id uuid primary key default gen_random_uuid(), autor_id uuid);
create table public.favorites (id uuid primary key default gen_random_uuid(), usuario_id uuid);
create table public.reviews (
  id uuid primary key default gen_random_uuid(),
  product_id uuid, reviewer_id uuid, reviewed_id uuid, anonymized_at timestamptz
);
create table public.sale_confirmations (id uuid primary key default gen_random_uuid(), buyer_id uuid, seller_id uuid);
create table public.coupons (id uuid primary key default gen_random_uuid(), vendedor_id uuid);
create table public.disputes (id uuid primary key default gen_random_uuid(), reporter_id uuid, reported_id uuid);
create table public.seller_verification (id uuid primary key default gen_random_uuid(), user_id uuid);
create table public.trust_level_verification (id uuid primary key default gen_random_uuid(), user_id uuid);
create table public.bookings (id uuid primary key default gen_random_uuid(), comprador_id uuid, vendedor_id uuid);
create table public.service_availability (id uuid primary key default gen_random_uuid(), servicio_id uuid);
create table public.product_variants (id uuid primary key default gen_random_uuid(), producto_id uuid);
create table public.media_assets (id uuid primary key default gen_random_uuid(), owner_type text, owner_id uuid);
create table public.account_deletion_log (
  id              uuid primary key default gen_random_uuid(),
  deleted_user_id uuid not null,
  deleted_at      timestamptz not null default now(),
  summary         jsonb,
  expires_at      timestamptz not null default (now() + interval '90 days')
);

-- Privilegios por omision de Supabase: service_role recibe todo lo de public.
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
`;

/** Lo que llama a funciones de comunidades: va despues de cargarlas. */
const SQL_DESPUES_DE_FUNCIONES = `
alter table public.community_posts add constraint community_posts_imagenes_validas
  check (public.community_post_imagenes_validas(imagenes, author_id, community_id));

create policy "comunidades: el directorio es para quien tiene sesion"
  on public.communities for select to authenticated
  using (
    (is_hidden = false and archived_at is null)
    or owner_id = (select auth.uid())
    or (select public.has_role((select auth.uid()), 'admin'::app_role))
    or (select public.has_role((select auth.uid()), 'moderator'::app_role))
  );

create policy "membresias: la mia, o el padron si modero esa comunidad"
  on public.community_members for select to authenticated
  using (
    user_id = (select auth.uid())
    or public.es_moderador_de_comunidad(community_id)
    or (select public.has_role((select auth.uid()), 'admin'::app_role))
  );

create policy "publicaciones: solo dentro de mi comunidad"
  on public.community_posts for select to authenticated
  using (
    author_id = (select auth.uid())
    or (select public.has_role((select auth.uid()), 'admin'::app_role))
    or (select public.has_role((select auth.uid()), 'moderator'::app_role))
    or (
      is_hidden = false
      and (
        community_id in (select public.mis_comunidades_ids())
        or community_id in (select public.comunidades_publicas_ids())
      )
      and not public.autor_vetado_para_mi(author_id)
      and exists (
        select 1 from public.communities c
         where c.id = community_posts.community_id
           and c.is_hidden = false
           and c.archived_at is null
      )
    )
  );

create policy "solicitudes: la mia"
  on public.community_join_requests for select to authenticated
  using (
    user_id = (select auth.uid())
    or (select public.has_role((select auth.uid()), 'admin'::app_role))
  );
`;

/**
 * Va al final de la base: desde aqui, como en Supabase, lo que se crea en
 * public nace con todos los privilegios para anon, authenticated y
 * service_role, y la migracion tiene que revocarlos. Asi una prueba de "anon
 * en cero" falla si la migracion olvida el revoke.
 */
const SQL_PRIVILEGIOS_POR_OMISION = `
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
`;

function sqlPermisosDeFunciones(): string {
  return FUNCIONES_REALES.map((nombre) => {
    const roles = [...(EJECUTAN[nombre] ?? [])];
    if (nombre.startsWith("public.")) roles.push("service_role");
    const revoca = `revoke all on function ${nombre} from public, anon, authenticated, service_role;`;
    return roles.length === 0
      ? revoca
      : `${revoca}\ngrant execute on function ${nombre} to ${roles.join(", ")};`;
  }).join("\n");
}

async function ejecutar(db: PGlite, que: string, sql: string): Promise<void> {
  try {
    await db.exec(sql);
  } catch (error) {
    const detalle = error instanceof Error ? error.message : String(error);
    throw new Error(`Arnes de comunidades: fallo ${que}: ${detalle}`, { cause: error });
  }
}

/** PGlite con las tablas de comunidades y sus funciones y triggers reales. */
export async function crearBaseComunidades(): Promise<PGlite> {
  const raiz = raizDelRepo();
  const fuentes = await Promise.all(ARCHIVOS_FUENTE.map((archivo) => leerMigracion(raiz, archivo)));
  const funciones = FUNCIONES_REALES.map((nombre) => ({
    nombre,
    sql: ultimaDefinicion(fuentes, nombre, extraerFuncionTalCual),
  }));
  const triggers = TRIGGERS_REALES.map((nombre) => ({
    nombre,
    sql: ultimaDefinicion(fuentes, nombre, extraerTrigger),
  }));
  const hasRole = extraerFuncion(await leerMigracion(raiz, FUENTE_HAS_ROLE), "public.has_role");
  if (hasRole === null) throw new Error(`No encontre has_role en ${FUENTE_HAS_ROLE}`);

  const db = new PGlite();
  try {
    await ejecutar(db, "el entorno", SQL_ENTORNO);
    await ejecutar(db, "las tablas", SQL_TABLAS);
    await ejecutar(db, "has_role", hasRole);
    // 20260425000001_fix_security_definer_search_path.sql
    await ejecutar(
      db,
      "el search_path de has_role",
      "alter function public.has_role(uuid, public.app_role) set search_path = public, pg_temp;",
    );
    await ejecutar(db, "check_function_bodies", "set check_function_bodies = off;");
    for (const { nombre, sql } of funciones) await ejecutar(db, nombre, sql);
    await ejecutar(db, "check_function_bodies", "reset check_function_bodies;");
    await ejecutar(db, "las policies y el CHECK de imagenes", SQL_DESPUES_DE_FUNCIONES);
    for (const { nombre, sql } of triggers) await ejecutar(db, `el trigger ${nombre}`, sql);
    await ejecutar(db, "los permisos de las funciones", sqlPermisosDeFunciones());
    await ejecutar(db, "los privilegios por omision", SQL_PRIVILEGIOS_POR_OMISION);
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}

/** El texto de una migracion, por su ruta desde la raiz del repo. */
async function leerRuta(ruta: string): Promise<string> {
  try {
    return await readFile(join(raizDelRepo(), ruta), "utf8");
  } catch (error) {
    throw new Error(`No pude leer ${ruta}`, { cause: error });
  }
}

/** crearBaseComunidades y encima cada migracion, en orden y en su propia transaccion como apply-migration.mjs. */
async function crearBaseCon(rutas: readonly string[]): Promise<PGlite> {
  const migraciones = await Promise.all(rutas.map(leerRuta));
  const db = await crearBaseComunidades();
  try {
    for (const migracion of migraciones) {
      await db.transaction(async (tx) => {
        await tx.exec(migracion);
      });
    }
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}

/** crearBaseComunidades + MIGRACION_ORGANIZADORES: la base sobre la que se aplica MIGRACION_INDICES_Y_CURSORES. */
export function crearBaseSoloOrganizadores(): Promise<PGlite> {
  return crearBaseCon([MIGRACION_ORGANIZADORES]);
}

/** La anterior + MIGRACION_INDICES_Y_CURSORES: la base sobre la que se aplica MIGRACION_AL_ELIMINAR. */
export function crearBaseConIndicesYCursores(): Promise<PGlite> {
  return crearBaseCon([MIGRACION_ORGANIZADORES, MIGRACION_INDICES_Y_CURSORES]);
}

/** La anterior + MIGRACION_AL_ELIMINAR: la base sobre la que se aplican MIGRACION_PUBLICAR_UNA_VEZ y MIGRACION_EVENTOS_AL_CERRAR. */
export function crearBaseConAlEliminar(): Promise<PGlite> {
  return crearBaseCon([MIGRACION_ORGANIZADORES, MIGRACION_INDICES_Y_CURSORES, MIGRACION_AL_ELIMINAR]);
}

const HASTA_EVENTOS_AL_CERRAR = [
  MIGRACION_ORGANIZADORES, MIGRACION_INDICES_Y_CURSORES, MIGRACION_AL_ELIMINAR, MIGRACION_PUBLICAR_UNA_VEZ,
  MIGRACION_EVENTOS_AL_CERRAR,
] as const;

/**
 * La anterior + esas dos: la base sobre la que se aplican MIGRACION_INVITACION_PIDE_APROBACION,
 * MIGRACION_AVISO_AL_CERRAR_CORTO y MIGRACION_EVENTOS_DOS_ORGANIZADORES.
 */
export function crearBaseConEventosAlCerrar(): Promise<PGlite> {
  return crearBaseCon(HASTA_EVENTOS_AL_CERRAR);
}

const HASTA_EVENTOS_DOS_ORGANIZADORES = [
  ...HASTA_EVENTOS_AL_CERRAR, MIGRACION_INVITACION_PIDE_APROBACION, MIGRACION_AVISO_AL_CERRAR_CORTO,
  MIGRACION_EVENTOS_DOS_ORGANIZADORES,
] as const;

/** La anterior + esas tres: la base sobre la que se aplica MIGRACION_BUSCAR_Y_MANDO. */
export function crearBaseConEventosDosOrganizadores(): Promise<PGlite> {
  return crearBaseCon(HASTA_EVENTOS_DOS_ORGANIZADORES);
}

/** Todas las migraciones de comunidades: la base de hoy. */
export function crearBaseConOrganizadores(): Promise<PGlite> {
  return crearBaseCon([...HASTA_EVENTOS_DOS_ORGANIZADORES, MIGRACION_BUSCAR_Y_MANDO]);
}

// ---------------------------------------------------------------------------
// Sesion y errores
// ---------------------------------------------------------------------------

/**
 * Corre `fn` con el rol y el auth.uid() de una sesion (como asUser de
 * test-community-identity-sql.ts). Al terminar vuelve a postgres sin sesion,
 * asi que no se anida: la llamada de dentro deja a la de fuera como postgres.
 */
export async function comoUsuario<T>(
  db: PGlite,
  userId: string | null,
  fn: () => Promise<T>,
  rol: "authenticated" | "anon" | "service_role" = "authenticated",
): Promise<T> {
  if (!ROLES_DE_SESION.includes(rol)) throw new Error(`comoUsuario: rol desconocido ${String(rol)}`);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId ?? ""]);
  await db.exec(`set role ${rol}`);
  try {
    return await fn();
  } finally {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub', '', false)");
  }
}

/** Falla si `p` no falla, si el mensaje no casa o si el SQLSTATE no es `codigo`. */
export async function esperaError(p: Promise<unknown>, mensaje: RegExp, codigo?: string): Promise<void> {
  let fallo = false;
  let error: unknown;
  try {
    await p;
  } catch (e) {
    fallo = true;
    error = e;
  }
  assert.ok(fallo, `Se esperaba un error que casara con ${mensaje} y no hubo error`);
  const texto = error instanceof Error ? error.message : String(error);
  assert.match(texto, mensaje);
  if (codigo !== undefined) {
    const real = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
    assert.equal(real, codigo, `SQLSTATE de "${texto}"`);
  }
}

// ---------------------------------------------------------------------------
// Datos de prueba (uuid generados; nada de cuentas reales)
// ---------------------------------------------------------------------------

/** Cuenta (auth.users + profiles). Devuelve su id. */
export async function nuevoPerfil(
  db: PGlite,
  o: { oculto?: boolean; nombre?: string } = {},
): Promise<string> {
  const id = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [id]);
  await db.query(
    "insert into public.profiles (id, nombre, username, is_hidden) values ($1, $2, $3, $4)",
    [id, o.nombre ?? `Vecino ${id.slice(0, 8)}`, `u_${id.replace(/-/g, "").slice(0, 24)}`, o.oculto ?? false],
  );
  return id;
}

/** Comunidad viva en Puebla, con la fila 'owner' de su dueno. Devuelve su id. */
export async function nuevaComunidad(
  db: PGlite,
  ownerId: string,
  o: { privada?: boolean; oculta?: boolean; archivada?: boolean } = {},
): Promise<string> {
  const id = randomUUID();
  const nombre = `Comunidad ${id.slice(0, 8)}`;
  await db.query(
    `insert into public.communities
       (id, nombre, nombre_norm, celda, owner_id, fundador_id, centro, centro_fundacion,
        es_privada, is_hidden, archived_at)
     values ($1, $2, lower($2), $3, $4, $4,
             point(-98.2, 19.04)::public.geography, point(-98.2, 19.04)::public.geography,
             $5, $6, case when $7::boolean then now() end)`,
    [id, nombre, `celda-${id}`, ownerId, o.privada ?? false, o.oculta ?? false, o.archivada ?? false],
  );
  await db.query(
    "insert into public.community_members (community_id, user_id, role) values ($1, $2, 'owner')",
    [id, ownerId],
  );
  return id;
}

/** Fila viva de miembro (si ya habia salido, vuelve con ese rol). */
export async function nuevoMiembro(
  db: PGlite,
  communityId: string,
  userId: string,
  rol: "member" | "moderator" = "member",
): Promise<void> {
  await db.query(
    `insert into public.community_members (community_id, user_id, role) values ($1, $2, $3)
     on conflict (user_id, community_id) do update set role = excluded.role, left_at = null`,
    [communityId, userId, rol],
  );
}

/** `a` bloquea a `b`. */
export async function bloquear(db: PGlite, a: string, b: string): Promise<void> {
  await db.query("insert into public.user_blocks (blocker_id, blocked_id) values ($1, $2)", [a, b]);
}

/** Rol de VICINO (user_roles). */
export async function darRol(db: PGlite, userId: string, rol: "admin" | "moderator"): Promise<void> {
  await db.query(
    "insert into public.user_roles (user_id, role) values ($1, $2::public.app_role) on conflict do nothing",
    [userId, rol],
  );
}
