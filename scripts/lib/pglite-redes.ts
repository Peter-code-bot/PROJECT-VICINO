/**
 * Arnes PGlite de «Mis redes»: lo minimo de Supabase, las bandejas de WhatsApp y de Instagram y Messenger como las dejan
 * sus migraciones, y los pasos de una conexion llamados como los llama el servidor.
 *
 * Las llaves las cifra el cofre de la app (apps/web/lib/redes/cofre.ts), no una copia: asi se ve que la base acepta lo
 * que el cofre escribe y que lo que devuelve se puede abrir.
 *
 * PGlite tiene una sola conexion. Lo que pasa a la vez se prueba con estos mismos pasos sobre conexion-psql.ts.
 */
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import { basename } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { cargarReal } from "../../apps/web/lib/pruebas/cargar-real";
import { funcionesQueEscribe, sinCargar } from "./migraciones.mjs";
import { extraerFuncionTalCual } from "./pglite-comunidades";
import { estado, leerDelRepo } from "./pglite-moderacion";

export const MIGRACION = "supabase/migrations/20261228000000_redes_del_vendedor.sql";
export const REVERSION = "docs/rollback/20261228000000_redes_del_vendedor_rollback.sql";
/** La siguiente: lo que llega de una cuenta que su tienda ya solto. */
export const SOLTAR = "supabase/migrations/20261228001000_redes_soltar_una_cuenta.sql";
export const REVERSION_DE_SOLTAR = "docs/rollback/20261228001000_redes_soltar_una_cuenta_rollback.sql";
/** Y la de lo que Meta avisa: alguien quito el permiso, o pide que se borre lo suyo. */
export const AVISOS = "supabase/migrations/20261229000300_avisos_de_meta.sql";
export const REVERSION_DE_AVISOS = "docs/rollback/20261229000300_avisos_de_meta_rollback.sql";
/** Lo que la base sabe de un WhatsApp: si su tienda lo solto, si lo quito desde su telefono, si Meta ya no lo tiene. */
export const AL_DIA = "supabase/migrations/20261231000600_redes_whatsapp_al_dia.sql";
export const REVERSION_DE_AL_DIA = "docs/rollback/20261231000600_redes_whatsapp_al_dia_rollback.sql";
/** Y la de abrir «Mis redes» a todas las tiendas, sin la lista. */
export const A_TODOS = "supabase/migrations/20261231000700_redes_abrir_a_todos.sql";
export const REVERSION_DE_A_TODOS = "docs/rollback/20261231000700_redes_abrir_a_todos_rollback.sql";
/** Y la que deja esa lista en manos del servidor, que antes pide la clave del panel. */
export const CON_CLAVE = "supabase/migrations/20261231001300_lista_de_tiendas_con_clave.sql";
export const REVERSION_DE_CON_CLAVE = "docs/rollback/20261231001300_lista_de_tiendas_con_clave_rollback.sql";
/** Y la de borrar: un mensaje, una conversacion, o una cuenta con todo lo suyo. */
export const BORRAR = "supabase/migrations/20261231001100_borrar_en_las_redes.sql";
export const REVERSION_DE_BORRAR = "docs/rollback/20261231001100_borrar_en_las_redes_rollback.sql";
/** Y la de marcar leida una de WhatsApp con la cuenta suspendida. */
export const LEIDA = "supabase/migrations/20261231004400_whatsapp_leida_con_la_cuenta_suspendida.sql";
/** Y la de las respuestas automaticas: no dejan leida la conversacion. */
export const AUTOMATICAS = "supabase/migrations/20261231004500_redes_respuestas_automaticas.sql";
export const REVERSION_DE_AUTOMATICAS = "docs/rollback/20261231004500_redes_respuestas_automaticas_rollback.sql";
/** Y la de atender desde el panel a quien pide que se borre lo suyo. */
export const EN_EL_PANEL = "supabase/migrations/20261231006100_solicitudes_de_borrado_en_el_panel.sql";
export const REVERSION_DE_EN_EL_PANEL = "docs/rollback/20261231006100_solicitudes_de_borrado_en_el_panel_rollback.sql";
/** Y la que avisa a la otra persona de cada cita al cerrar una cuenta: vuelve a escribir la baja. */
export const CITAS = "supabase/migrations/20261231005400_cierre_de_cuenta_avisa_de_sus_citas.sql";
export const REVERSION_DE_CITAS = "docs/rollback/20261231005400_cierre_de_cuenta_avisa_de_sus_citas_rollback.sql";
/** Y la que anota cuando el equipo desconecta una cuenta de Instagram o Messenger. */
export const DESCONECTAR = "supabase/migrations/20261231006000_bitacora_al_desconectar_una_cuenta.sql";
export const REVERSION_DE_DESCONECTAR = "docs/rollback/20261231006000_bitacora_al_desconectar_una_cuenta_rollback.sql";

export const PAPELES = ["anon", "authenticated", "service_role"] as const;
export type Papel = (typeof PAPELES)[number];
export type Red = "instagram" | "messenger" | "whatsapp";
export type Superficie = "web" | "app";
export type Fila = Record<string, unknown>;

/** Lo que estos pasos piden de una base: la da PGlite, y tambien una sesion de psql. */
export interface Base {
  exec(sql: string): Promise<unknown>;
  query<T>(sql: string, valores?: unknown[]): Promise<{ rows: T[] }>;
}

/** Lo que contesta la base cuando dice que no. */
export const TEXTOS = {
  noDisponible: "Conectar redes todavía no está disponible en tu cuenta.",
  suspendida: "Tu cuenta está suspendida.",
  noLaEncontramos: "No encontramos esta conexión. Empieza de nuevo.",
  yaNoVale: "Esta conexión ya se usó o se venció. Empieza de nuevo.",
  noEsperaLlave: "Ese intento no espera una llave.",
  noLaCompartiste: "Esa cuenta no es de las que compartiste.",
  deOtraTienda: "Esa cuenta ya está conectada a otra tienda de VICINO.",
  yaTienesNumero: "Ya tienes otro número conectado. Quita ese primero.",
  yaTienesCuenta: "Ya tienes otra cuenta conectada. Quita esa primero.",
  muchosIntentos: "Llevas muchos intentos. Espera una hora.",
} as const;

/** Quien administra VICINO en estas pruebas. */
export const ADMIN = randomUUID();

const MINIMO_DE_SUPABASE = `
-- Los papeles son de todo el servidor: en uno que ya se uso pueden existir.
do $$ declare papel text; begin
  foreach papel in array array['anon', 'authenticated', 'service_role'] loop
    if to_regrole(papel) is null then execute format('create role %I', papel); end if;
  end loop;
end $$;
alter role service_role bypassrls;
create schema extensions; create schema auth; create schema vault; create schema vicino_guard;
create schema cron; create schema supabase_migrations;
grant usage on schema public, extensions, auth, vicino_guard to anon, authenticated, service_role;
-- Como en Supabase: lo que nace en public queda abierto a los tres.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
create function auth.uid() returns uuid language sql stable as
  $$ select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
create table vault.secrets (id uuid primary key default gen_random_uuid(), name text, secret text, created_at timestamptz default now());
create view vault.decrypted_secrets as select id, name, secret, secret as decrypted_secret, created_at from vault.secrets;
create table supabase_migrations.schema_migrations (version text primary key, name text);
create table cron.job (jobname text primary key, schedule text not null, command text not null);
create function cron.schedule(job_name text, schedule text, command text) returns bigint language sql as $$
  insert into cron.job values ($1, $2, $3)
  on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command;
  select 1::bigint $$;
create function cron.unschedule(job_name text) returns boolean language sql as
  $$ delete from cron.job where jobname = $1; select true $$;
create type public.app_role as enum ('admin', 'moderator', 'user');
create table public.profiles (
  id uuid primary key, nombre text not null, username text not null unique, nombre_negocio text, seller_type text,
  es_vendedor boolean default false, is_hidden boolean not null default false, created_at timestamptz default now());
alter table public.profiles enable row level security;
create table public.user_roles (
  user_id uuid references public.profiles (id) on delete cascade, role public.app_role, primary key (user_id, role));
create function public.has_role(_user_id uuid, _role public.app_role) returns boolean language sql stable security definer as
  $$ select exists (select 1 from public.user_roles where user_id = _user_id and role = _role) $$;
create table public.audit_log (
  id uuid primary key default gen_random_uuid(), created_at timestamptz not null default now(), actor_id uuid,
  action text not null, target_type text, target_id text, metadata jsonb default '{}'::jsonb);
create publication supabase_realtime;
insert into public.profiles (id, nombre, username) values ('${ADMIN}', 'Equipo', 'equipo');
insert into public.user_roles values ('${ADMIN}', 'admin');`;

const BANDEJAS = [
  "20261217100000_bandeja_whatsapp.sql",
  "20261222003000_whatsapp_envio_y_cierre.sql",
  "20261222235500_bandeja_meta.sql",
  "20261223235500_whatsapp_estado_por_id_propio.sql",
  "20261223235800_redes_edicion_y_visto.sql",
  "20261227000700_whatsapp_sin_numero.sql",
  "20261227000800_whatsapp_telefono_y_ediciones.sql",
].map((archivo) => `supabase/migrations/${archivo}`);

/** Lo que las bandejas usan de otras migraciones: la ultima version de cada funcion, tal como esta ahi. */
const FUNCIONES_SUELTAS: ReadonlyArray<[archivo: string, nombres: string[]]> = [
  ["20261003213000_identidad_publica_modo_tienda.sql", ["public.profile_public_name"]],
  ["20260912120000_suspension_impide_escribir.sql", ["vicino_guard.cuenta_suspendida"]],
];
const CANALES_DEL_EQUIPO = "20261223160000_bitacora_comunidades_y_whatsapp.sql";
const FUNCIONES_DE_CANALES = ["conectar_canal_whatsapp", "cambiar_estado_canal_whatsapp", "eliminar_canal_whatsapp"].map((nombre) => `public.${nombre}`);
/** La que da de baja una cuenta. Lo que borra no esta en esta base: quien la corre pone antes LO_QUE_BORRA_LA_BAJA. */
const BAJA_DE_CUENTA = "20261223233000_baja_conserva_disputas.sql";
const LA_BAJA = "public.delete_user_data";

/** Con sus comentarios: hay migraciones que no se aplican si la funcion que cambian no es, letra por letra, la que revisaron. */
async function funcionesDe(archivo: string, nombres: readonly string[]): Promise<string> {
  const sql = await leerDelRepo(`supabase/migrations/${archivo}`);
  return nombres.map((nombre) => {
    const definicion = extraerFuncionTalCual(sql, nombre);
    assert.ok(definicion, `${archivo} ya no define ${nombre}`);
    return definicion;
  }).join("\n");
}

const enUnaTransaccion = (sql: string) => `begin;\n${sql}\ncommit;`;
export const leerMigracion = async (ruta: string) => enUnaTransaccion(await leerDelRepo(ruta));

/** La base como esta antes de esta migracion, en los pasos que hay que correr. */
export async function pasosDeLaBase(): Promise<string[]> {
  return [
    MINIMO_DE_SUPABASE,
    ...(await Promise.all(FUNCIONES_SUELTAS.map(([archivo, nombres]) => funcionesDe(archivo, nombres)))),
    ...(await Promise.all(BANDEJAS.map(leerMigracion))),
    await funcionesDe(CANALES_DEL_EQUIPO, FUNCIONES_DE_CANALES),
    await funcionesDe(BAJA_DE_CUENTA, [LA_BAJA]),
    "revoke all on function public.delete_user_data(uuid) from public, anon, authenticated;",
  ];
}

/** Lo demas que borra la baja de una cuenta, con las columnas que mira. Vacio: aqui importa lo que hace con las redes. */
export const LO_QUE_BORRA_LA_BAJA = `
create table public.products_services (id uuid, creador_id uuid);
create table public.product_variants (producto_id uuid);
create table public.service_availability (servicio_id uuid);
create table public.media_assets (owner_type text, owner_id uuid);
create table public.messages (autor_id uuid);
create table public.chats (comprador_id uuid, vendedor_id uuid);
create table public.favorites (usuario_id uuid);
create table public.reviews (reviewer_id uuid, reviewed_id uuid, product_id uuid, anonymized_at timestamptz);
create table public.sale_confirmations (id uuid, buyer_id uuid, seller_id uuid);
create table public.disputes (sale_confirmation_id uuid, reporter_id uuid, reported_id uuid, evidencia text[]);
create table public.coupons (vendedor_id uuid);
create table public.bookings (comprador_id uuid, vendedor_id uuid);
create table public.notifications (user_id uuid, tipo text, titulo text, mensaje text, data jsonb);
create table public.appointments (buyer_id uuid, seller_id uuid, status text, appointment_date date, appointment_start time);
create table public.seller_verification (user_id uuid);
create table public.trust_level_verification (user_id uuid);
create table public.communities (id uuid, owner_id uuid, foto_path text);
create table public.community_members (community_id uuid, user_id uuid, role text, left_at timestamptz);
create table public.community_invites (id uuid, creada_por uuid);
create table public.community_join_requests (user_id uuid, resolved_by uuid);
create table public.community_posts (id uuid, author_id uuid, parent_post_id uuid);
create table public.community_post_likes (post_id uuid, user_id uuid);
create table public.community_post_quota (user_id uuid);
create table public.community_events (id uuid, creado_por uuid, foto_path text, post_id uuid);
create table public.community_event_rsvps (event_id uuid, user_id uuid);
create table public.account_deletion_log (deleted_user_id uuid, deleted_at timestamptz, summary jsonb);
create function public.pagos_bloquea_baja(uuid) returns boolean language sql as 'select false';
create function public.pagos_anonimizar_usuario(uuid) returns integer language sql as 'select 0';
create function public.comunidad_traspasa_mando(uuid, uuid) returns void language sql as '';`;

export async function crearBaseDeRedes(): Promise<PGlite> {
  const db = await PGlite.create({ extensions: { pgcrypto } });
  for (const paso of await pasosDeLaBase()) await db.exec(paso);
  return db;
}

/**
 * Las de «Mis redes», en el orden en que se ponen en la base de verdad: con la ultima quedan las funciones de hoy. BORRAR lleva un
 * numero menor que CON_CLAVE, pero se pone despues. No escriben las mismas funciones.
 */
const HASTA_HOY: readonly string[] = [MIGRACION, SOLTAR, AVISOS, AL_DIA, A_TODOS, CON_CLAVE, BORRAR, LEIDA, AUTOMATICAS, EN_EL_PANEL, CITAS, DESCONECTAR];

/**
 * Las que le faltan a una base para tener las funciones de hoy: todas, o las que van despues de esa. Se detiene si otra migracion
 * escribe una de esas funciones y no esta en la lista: se estaria probando la de antes.
 */
export function lasQueSiguen(desde?: string): readonly string[] {
  const nombre = (ruta: string) => basename(ruta, ".sql");
  const cargadas = [...BANDEJAS, ...HASTA_HOY].map(nombre);
  const suyas = new Set(cargadas.flatMap((migracion) => funcionesQueEscribe(migracion)));
  const faltan = [
    ...sinCargar([...cargadas, nombre(CANALES_DEL_EQUIPO)], (funcion) => funcion !== LA_BAJA && suyas.has(funcion)),
    // La baja se carga entera de BAJA_DE_CUENTA: de las que la escriben, solo cuentan las que vinieron despues.
    ...sinCargar(cargadas, (funcion) => funcion === LA_BAJA).filter((migracion) => migracion > nombre(BAJA_DE_CUENTA)),
  ];
  assert.deepEqual(faltan, [], "va en HASTA_HOY, de scripts/lib/pglite-redes.ts");
  return desde === undefined ? HASTA_HOY : HASTA_HOY.slice(HASTA_HOY.indexOf(desde) + 1);
}

/** Todo lo que la migracion puede tocar, para comparar antes y despues. */
export async function foto(db: PGlite) {
  const lineas = async (sql: string) => (await db.query<{ linea: string }>(sql)).rows.map(({ linea }) => linea).sort();
  const ESQUEMAS = "('public', 'redes_privadas')";
  return {
    ...(await estado(db)),
    esquemas: await lineas("select nspname::text as linea from pg_namespace where nspname !~ '^pg_'"),
    columnas: await lineas(`select concat_ws(' ', table_schema, table_name, column_name, data_type, is_nullable, column_default) as linea
      from information_schema.columns where table_schema in ${ESQUEMAS}`),
    restricciones: await lineas(`select concat_ws(' ', conrelid::regclass, conname, pg_get_constraintdef(oid)) as linea
      from pg_constraint where connamespace::regnamespace::text in ${ESQUEMAS}`),
    indices: await lineas(`select indexdef as linea from pg_indexes where schemaname in ${ESQUEMAS}`),
    tareas: await lineas("select concat_ws(' | ', jobname, schedule, command) as linea from cron.job"),
  };
}

/** Lo que falta por correr en cada conexion. Dos a la vez en la misma mezclarian sus transacciones y sus papeles. */
const turnos = new WeakMap<Base, Promise<unknown>>();
function enTurno<T>(db: Base, hacer: () => Promise<T>): Promise<T> {
  const suTurno = (turnos.get(db) ?? Promise.resolve()).then(hacer);
  turnos.set(db, suTurno.catch(() => undefined));
  return suTurno;
}

/** Corre una consulta con el papel y la sesion que pone PostgREST. Si falla, lanza el error de la base. */
export const como = <T = Fila>(db: Base, papel: Papel, persona: string | null, sql: string, valores: unknown[] = []): Promise<T[]> =>
  enTurno(db, () => correr<T>(db, papel, persona, sql, valores));

async function correr<T>(db: Base, papel: Papel, persona: string | null, sql: string, valores: unknown[]): Promise<T[]> {
  await db.exec("begin");
  try {
    const sesion = JSON.stringify({ role: papel, ...(persona ? { sub: persona } : {}) });
    await db.query("select set_config('request.jwt.claims', $1, true)", [sesion]);
    await db.exec(`set local role ${papel}`);
    const { rows } = await db.query<T>(sql, valores);
    await db.exec("commit");
    return rows;
  } catch (error) {
    await db.exec("rollback");
    throw error;
  }
}

/** Las que contestan una tabla: de esas, supabase.rpc() da la lista de filas. */
const DAN_FILAS = new Set(["llaves_de_red_por_revisar"]);

/** Una funcion por los nombres de sus parametros, como supabase.rpc(). */
export async function llamar<T>(
  db: Base, papel: Papel, persona: string | null, funcion: string, argumentos: Fila = {},
): Promise<T> {
  const lista = Object.keys(argumentos).map((nombre, i) => `${nombre} => $${i + 1}`).join(", ");
  if (DAN_FILAS.has(funcion)) return (await como(db, papel, persona, `select * from public.${funcion}(${lista})`, Object.values(argumentos))) as T;
  const filas = await como<{ r: T }>(db, papel, persona, `select public.${funcion}(${lista}) as r`, Object.values(argumentos));
  assert.equal(filas.length, 1);
  return filas[0]!.r;
}

/** Lo que Postgres dice de un fallo. PGlite le pega ademas la consulta y sus valores, que no salen de la base. */
export interface ErrorDeLaBase extends Error { code: string; detail?: string; hint?: string; where?: string }

/** Comprueba el codigo y el texto con los que falla, y devuelve el error. */
export async function rechaza(intento: Promise<unknown>, codigo: string, texto?: string | RegExp): Promise<ErrorDeLaBase> {
  const error = await intento.then(() => assert.fail(`tenia que fallar con ${codigo}`), (e: ErrorDeLaBase) => e);
  assert.equal(error.code, codigo, error.message);
  if (typeof texto === "string") assert.equal(error.message, texto);
  else if (texto) assert.match(error.message, texto);
  return error;
}

// --- El cofre, con dos claves maestras inventadas en cada corrida ---

export type Cofre = typeof import("../../apps/web/lib/redes/cofre");
export const cargarCofre = () => cargarReal<Cofre>("lib/redes/cofre.ts");
const nuevaClave = () => randomBytes(32).toString("base64");
const CLAVES = { REDES_LLAVE_MAESTRA_1: nuevaClave(), REDES_LLAVE_MAESTRA_2: nuevaClave() };
/** El entorno del servidor con la clave 1 o la 2 activa. */
export const entorno = (activa: 1 | 2) => ({ ...CLAVES, REDES_LLAVE_MAESTRA_ACTIVA: String(activa) });
/** Con la forma de una llave de Meta, armada al correr. */
export const nuevaLlave = () => `EAAfalsa${randomBytes(24).toString("hex")}`;

// --- Datos de prueba ---

/** Un identificador de Meta: solo digitos. */
export const idDeMeta = () => String(10 ** 14 + randomInt(10 ** 14));

/** Mete o saca a una tienda de la lista, como el panel: el servidor, a nombre de quien administra. En una base sin CON_CLAVE, con su sesion. */
export async function ponerEnLaLista(db: Base, tienda: string, esta: boolean): Promise<void> {
  const [base] = await como<{ pide_quien: boolean }>(db, "service_role", null,
    "select to_regprocedure('public.habilitar_redes_de_vendedor(uuid,uuid,boolean)') is not null as pide_quien");
  const cambio = { p_negocio_id: tienda, p_habilitado: esta };
  if (base!.pide_quien) await llamar(db, "service_role", null, "habilitar_redes_de_vendedor", { p_actor_id: ADMIN, ...cambio });
  else await llamar(db, "authenticated", ADMIN, "habilitar_redes_de_vendedor", cambio);
}

export interface DatosDeTienda { nombre?: string; negocio?: string; desde?: string; vende?: boolean; piloto?: boolean }

export async function nuevaTienda(
  db: Base, { nombre = "Ana", negocio, desde = "2026-03-01T12:00:00Z", vende = true, piloto = true }: DatosDeTienda = {},
): Promise<string> {
  const id = randomUUID();
  await db.query(
    "insert into public.profiles (id, nombre, username, nombre_negocio, seller_type, es_vendedor, created_at) values ($1, $2, $3, $4, $5, $6, $7)",
    [id, nombre, usuarioDe(id), negocio ?? null, negocio ? "business" : "casual", vende, desde]);
  if (piloto) await ponerEnLaLista(db, id, true);
  return id;
}
export const usuarioDe = (tienda: string) => `u_${tienda.slice(0, 8)}`;

// --- El viaje a la ventana de Meta, paso a paso ---

/** Lo que el servidor vio con la llave. `pagina_id` es de Messenger e Instagram; `waba_id` y `convive`, de WhatsApp. */
export interface Cuenta { cuenta_id: string; nombre?: string; pagina_id?: string; waba_id?: string; convive?: boolean }
export const pagina = () => {
  const id = idDeMeta();
  return { cuenta_id: id, pagina_id: id, nombre: "Panadería Ana" };
};
export const telefono = (waba_id = idDeMeta()) => ({ cuenta_id: idDeMeta(), waba_id, nombre: "+52 222 000 0000" });
export interface LlaveGuardada { id: string; valor: string; cifrada: string }
export interface Viaje {
  tienda: string; red: Red; superficie: Superficie; intento: string;
  /** Los pases del viaje. A la base llega solo su huella. */
  boleto: string; inicio: string | null; navegador: string; comprobante: string;
}
export interface Vuelta { intento_id: string; negocio_id: string; red: Red; superficie: Superficie; tienda: string; usuario: string; desde: string }
export interface LlaveLeida { llave_id: string; llave_cifrada: string; vence_at: string | null }

/** Los pasos sobre una base. Los del servidor van con su llave; los de una tienda, con su sesion. */
export function pasosEn(db: Base, cofre: Cofre) {
  const huella = (pase: string | null) => (pase === null ? null : cofre.huellaDePase(pase));
  const servidor = <T>(funcion: string, argumentos?: Fila) => llamar<T>(db, "service_role", null, funcion, argumentos);
  const persona = <T>(quien: string, funcion: string, argumentos?: Fila) => llamar<T>(db, "authenticated", quien, funcion, argumentos);

  async function empezar(tienda: string, red: Red, superficie: Superficie = "web"): Promise<Viaje> {
    const boleto = cofre.generarPase();
    const inicio = superficie === "web" ? cofre.generarPase() : null;
    const intento = await servidor<string>("empezar_conexion_de_red", {
      p_negocio_id: tienda, p_red: red, p_superficie: superficie, p_estado_hash: huella(boleto),
      ...(inicio ? { p_inicio_hash: huella(inicio) } : {}),
    });
    return { tienda, red, superficie, intento, boleto, inicio, navegador: cofre.generarPase(), comprobante: cofre.generarPase() };
  }

  const abrir = ({ boleto, navegador, inicio }: Pick<Viaje, "boleto" | "navegador" | "inicio">) =>
    servidor<Fila | null>("abrir_conexion_de_red", {
      p_estado_hash: huella(boleto), p_navegador_hash: huella(navegador), ...(inicio ? { p_inicio_hash: huella(inicio) } : {}),
    });

  const volver = ({ boleto, navegador }: Pick<Viaje, "boleto" | "navegador">) =>
    servidor<Vuelta | null>("recibir_vuelta_de_red", { p_estado_hash: huella(boleto), p_navegador_hash: huella(navegador) });

  async function guardar(viaje: Viaje, cuentas: Cuenta[], valor = nuevaLlave(), deMeta: Fila = {}): Promise<LlaveGuardada> {
    const id = randomUUID();
    const cifrada = cofre.cifrarLlave(new cofre.Llave(valor), { fila: id, tienda: viaje.tienda, red: viaje.red }, entorno(1));
    await servidor("guardar_llave_de_red", {
      p_intento_id: viaje.intento, p_llave_id: id, p_llave_cifrada: cifrada, p_permisos: ["mensajes"],
      p_opciones: JSON.stringify(cuentas), p_comprobante_hash: huella(viaje.comprobante), ...deMeta,
    });
    return { id, valor, cifrada };
  }

  /** Hasta que Meta regresa: falta guardar la llave. */
  async function deVuelta(tienda: string, red: Red, superficie?: Superficie): Promise<Viaje> {
    const viaje = await empezar(tienda, red, superficie);
    assert.ok(await abrir(viaje));
    assert.ok(await volver(viaje));
    return viaje;
  }

  /** Hasta donde la tienda elige cuenta y confirma. */
  async function hastaConfirmar(tienda: string, red: Red, cuentas: Cuenta[], superficie?: Superficie) {
    const viaje = await deVuelta(tienda, red, superficie);
    return { viaje, llave: await guardar(viaje, cuentas) };
  }

  const terminar = (viaje: Pick<Viaje, "tienda" | "comprobante">, cuenta: string) =>
    servidor<string>("terminar_conexion_de_red", {
      p_negocio_id: viaje.tienda, p_comprobante_hash: huella(viaje.comprobante), p_cuenta_id: cuenta,
    });

  async function conectar(tienda: string, red: Red, cuenta: Cuenta, superficie?: Superficie) {
    const { viaje, llave } = await hastaConfirmar(tienda, red, [cuenta], superficie);
    return { viaje, llave, canal: await terminar(viaje, cuenta.cuenta_id) };
  }

  return {
    servidor, persona, empezar, abrir, volver, deVuelta, guardar, hastaConfirmar, terminar, conectar,
    ver: (quien: string, comprobante: string) => persona<Fila | null>(quien, "ver_conexion_de_red", { p_comprobante_hash: huella(comprobante) }),
    cancelar: (navegador: string) => servidor<boolean>("cancelar_conexion_de_red", { p_navegador_hash: huella(navegador) }),
    leer: (red: Red, canal: string, tienda: string) =>
      servidor<LlaveLeida | null>("leer_llave_de_red", { p_red: red, p_canal_id: canal, p_negocio_id: tienda }),
    anotar: (llave: string, conexion: string | null) => servidor<boolean>("anotar_conexion_de_red", { p_llave_id: llave, p_conexion: conexion }),
    desconectar: (quien: string, red: Red, canal: string) => persona<boolean>(quien, "desconectar_mi_red", { p_red: red, p_canal_id: canal }),
    vencer: () => servidor("vencer_conexiones_de_red"),
    /** Un aviso de WhatsApp, como lo entrega Meta: sin sesion. Quien decide es su firma. */
    avisar: ({ firma, cuerpo }: { firma: string; cuerpo: string }) =>
      llamar<Fila>(db, "anon", null, "ingerir_webhook_whatsapp", { p_firma: firma, p_cuerpo: cuerpo }),
  };
}

// --- Los avisos de Meta ---

function firmado(secreto: string, aviso: Fila) {
  const cuerpo = JSON.stringify(aviso);
  return { firma: `sha256=${createHmac("sha256", secreto).update(cuerpo).digest("hex")}`, cuerpo };
}

/** Un aviso como lo manda Meta, con su firma. */
export const avisoDeMeta = (secreto: string, red: Exclude<Red, "whatsapp">, cuenta: string, eventos: Fila[], cuando = Date.now()) =>
  firmado(secreto, { object: red === "instagram" ? "instagram" : "page", entry: [{ id: cuenta, time: cuando, messaging: eventos }] });

/** Lo mismo de WhatsApp. Cada cambio dice de que numero es: un aviso puede traer los de varios. */
export const avisoDeWhatsApp = (secreto: string, cambios: Array<{ numero: string; field?: string; value: Fila }>) =>
  firmado(secreto, {
    object: "whatsapp_business_account",
    // Con otra cuenta cada vez: el mismo cuerpo dos veces es el mismo aviso, y la base no lo vuelve a leer.
    entry: [{ id: idDeMeta(), changes: cambios.map(({ numero, field = "messages", value }) => ({ field, value: { metadata: { phone_number_id: numero }, ...value } })) }],
  });

/** Un mensaje de Instagram. */
export const avisoDeInstagram = (secreto: string, cuenta: string, mid: string, cuando = Date.now()) =>
  avisoDeMeta(secreto, "instagram", cuenta, [
    { sender: { id: "900000000000001" }, recipient: { id: cuenta }, timestamp: cuando, message: { mid, text: "Hola" } },
  ], cuando);

/**
 * Algo que le paso a una cuenta de WhatsApp entera. `time` va en segundos. El `id` de `entry` no dice de que cuenta es: al
 * quitar la conexion, es el negocio que recibe el aviso. `mas`: otros cambios en el mismo aviso.
 */
export const avisoDeCuentaDeWhatsApp = (secreto: string, value: unknown, entry: Fila = {}, mas: Fila[] = []) =>
  firmado(secreto, {
    object: "whatsapp_business_account",
    entry: [{ id: idDeMeta(), time: Math.floor(Date.now() / 1000), ...entry, changes: [{ field: "account_update", value }, ...mas] }],
  });
