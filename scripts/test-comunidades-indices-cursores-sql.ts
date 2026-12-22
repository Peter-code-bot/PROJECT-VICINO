/**
 * Migracion de indices y cursores (20261221190000), encima de la de organizadores (20261214120000), con las funciones
 * REALES de comunidades cargadas en PGlite (scripts/lib/pglite-comunidades.ts):
 * - cada llave foranea de una sola columna tiene un indice que empieza por ella (la regla de 20260827140000);
 * - DO $freno$: se aplica solo sobre las definiciones que espera; sobre otras no cambia nada y dice cual es;
 * - la base va antes que la web: la app llama por nombre y sin p_desde_user, y cada funcion tiene una sola firma;
 * - DO $verify$ nombra cada desvio;
 * - la reversion (docs/rollback/20261221190000_comunidades_indices_y_cursores_rollback.sql) deja las funciones y los
 *   indices como en 20261214120000.
 * Que responde cada funcion: test-comunidades-eventos-lecturas-sql.ts y test-comunidades-expulsion-sql.ts.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-indices-cursores-sql.ts
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  comoUsuario, crearBaseConOrganizadores, crearBaseSoloOrganizadores, esperaError, extraerFuncion,
  MIGRACION_INDICES_Y_CURSORES, MIGRACION_ORGANIZADORES, nuevaComunidad, nuevoMiembro, nuevoPerfil,
} from "./lib/pglite-comunidades";

const REVERSION = "docs/rollback/20261221190000_comunidades_indices_y_cursores_rollback.sql";

interface Funcion { nombre: string; anterior: string; firma: string; md5: string; ruta: string }
interface Llave { llave: string; cubierta: boolean }
interface Mutacion { que: string; sql: string; error: RegExp }
interface Foto { funciones: string[]; indices: string[] }

/** Las tres funciones: su firma en 20261214120000 y el md5 de ese cuerpo, y la firma y el search_path finales. */
const FUNCIONES: readonly Funcion[] = [
  {
    nombre: "asistentes_de_evento",
    anterior: "public.asistentes_de_evento(uuid, integer, timestamptz)",
    firma: "public.asistentes_de_evento(uuid, integer, timestamptz, uuid)",
    md5: "4ac55bc823539762774925a351838046",
    ruta: "search_path=public",
  },
  {
    nombre: "vetados_de_comunidad",
    anterior: "public.vetados_de_comunidad(uuid)",
    firma: "public.vetados_de_comunidad(uuid, integer, timestamptz, uuid)",
    md5: "1106e35a41ea088e25399718a2bd24ea",
    ruta: 'search_path=""',
  },
  {
    nombre: "expulsar_miembro_comunidad",
    anterior: "public.expulsar_miembro_comunidad(uuid, uuid, boolean)",
    firma: "public.expulsar_miembro_comunidad(uuid, uuid, boolean)",
    md5: "e2ee7145cd41b11ba7d85a6ce7317b16",
    ruta: 'search_path=""',
  },
];

/** Las seis tablas de organizadores: la regla de las llaves foraneas las mira enteras. */
const TABLAS: readonly string[] = [
  "community_invites", "community_invite_redemptions", "community_events", "community_event_rsvps",
  "community_bans", "community_post_pins",
];
/** Las llaves que cubre esta migracion; las otras ocho del alcance ya tienen indice en 20261214120000. */
const LLAVES_QUE_CUBRE: readonly string[] = [
  "communities.organizador_id", "communities.organizador_verificado_por", "community_bans.user_id",
  "community_bans.vetado_por", "community_events.creado_por", "community_invites.creada_por",
  "community_post_pins.fijada_por",
];
/** Los nueve indices de la migracion, como los escribe pg_get_indexdef. */
const INDICES: readonly string[] = [
  "CREATE INDEX idx_communities_organizador_id ON public.communities USING btree (organizador_id) "
    + "WHERE (organizador_id IS NOT NULL)",
  "CREATE INDEX idx_communities_organizador_verificado_por ON public.communities "
    + "USING btree (organizador_verificado_por) WHERE (organizador_verificado_por IS NOT NULL)",
  "CREATE INDEX idx_community_bans_comunidad ON public.community_bans USING btree (community_id, created_at, user_id)",
  "CREATE INDEX idx_community_bans_user_id ON public.community_bans USING btree (user_id)",
  "CREATE INDEX idx_community_bans_vetado_por ON public.community_bans USING btree (vetado_por)",
  "CREATE INDEX idx_community_event_rsvps_evento ON public.community_event_rsvps "
    + "USING btree (event_id, created_at, user_id)",
  "CREATE INDEX idx_community_events_creado_por ON public.community_events USING btree (creado_por)",
  "CREATE INDEX idx_community_invites_creada_por ON public.community_invites USING btree (creada_por)",
  "CREATE INDEX idx_community_post_pins_fijada_por ON public.community_post_pins USING btree (fijada_por)",
];

let db: PGlite;
before(async () => { db = await crearBaseConOrganizadores(); });
after(async () => { await db?.close(); });

// --- Ayudantes de esta prueba ------------------------------------------------

const escapar = (texto: string): string => texto.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** El SQL sin las lineas de comentario ni las vacias. */
const sinComentarios = (sql: string): string =>
  sql.split("\n").filter((l) => l.trim() !== "" && !l.trimStart().startsWith("--")).join("\n");

/** La unica fila de un resultado. */
function sola<T>(rows: T[]): T {
  assert.equal(rows.length, 1, "se esperaba exactamente una fila");
  return rows[0] as T;
}
/** El texto de una funcion como lo guarda Postgres. */
const definicion = async (base: PGlite, firma: string): Promise<string> =>
  sola((await base.query<{ d: string }>("select pg_get_functiondef($1::regprocedure) as d", [firma])).rows).d;
/** El md5 del cuerpo vivo, con la formula del freno (sin el \r de los saltos). */
const md5DelCuerpo = async (base: PGlite, firma: string): Promise<string> =>
  sola((await base.query<{ m: string }>(
    "select md5(replace(p.prosrc, chr(13) || chr(10), chr(10))) as m from pg_proc p where p.oid = $1::regprocedure",
    [firma])).rows).m;

const migracion = (): Promise<string> => readFile(MIGRACION_INDICES_Y_CURSORES, "utf8");
/** Aplica la migracion como apply-migration.mjs: el archivo entero en una transaccion. */
async function aplicar(base: PGlite): Promise<void> {
  const sql = await migracion();
  await base.transaction(async (tx) => { await tx.exec(sql); });
}
/** Corre la reversion, que trae su BEGIN y su COMMIT. */
const revertir = async (base: PGlite): Promise<void> => { await base.exec(await readFile(REVERSION, "utf8")); };

/** El bloque `DO $<etiqueta>$ ... $<etiqueta>$;` de un archivo (por omision, la migracion), el que empieza una linea. */
async function bloque(etiqueta: string, archivo: string = MIGRACION_INDICES_Y_CURSORES): Promise<string> {
  const sql = await readFile(archivo, "utf8");
  const marca = `$${etiqueta}$`;
  const inicio = sql.search(new RegExp(String.raw`^DO \$${etiqueta}\$\s*$`, "m"));
  assert.ok(inicio >= 0, `${archivo} no tiene el bloque DO ${marca}`);
  const fin = sql.indexOf(`${marca};`, inicio + 3 + marca.length);
  assert.ok(fin > inicio, `el bloque DO ${marca} no cierra`);
  return sql.slice(inicio, fin + marca.length + 1);
}

/** Corre `fn` dentro de una transaccion que siempre se deshace. */
async function sinDejarHuella(base: PGlite, fn: () => Promise<void>): Promise<void> {
  await base.exec("begin");
  try {
    await fn();
  } finally {
    await base.exec("rollback");
  }
}

/**
 * Las funciones de public (definicion, comentario y permisos) y sus indices, una linea por objeto. La ACL va con sus
 * entradas ordenadas: el orden de un aclitem[] no cambia ningun permiso.
 */
async function foto(base: PGlite): Promise<Foto> {
  const funciones = await base.query<{ f: string }>(
    `select p.oid::regprocedure::text || ' | ' || md5(pg_get_functiondef(p.oid)) || ' | '
            || md5(coalesce(obj_description(p.oid, 'pg_proc'), '')) || ' | '
            || coalesce((select string_agg(x::text, ',' order by x::text) from unnest(p.proacl) x), '') as f
       from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p')`);
  const indices = await base.query<{ f: string }>(
    `select pg_get_indexdef(i.indexrelid) as f
       from pg_index i join pg_class c on c.oid = i.indexrelid
      where c.relnamespace = 'public'::regnamespace`);
  return { funciones: funciones.rows.map((r) => r.f).sort(), indices: indices.rows.map((r) => r.f).sort() };
}
/** De una foto, las funciones que no son las tres de la migracion. */
const ajenas = ({ funciones }: Foto): string[] =>
  funciones.filter((f) => !FUNCIONES.some(({ nombre }) => f.startsWith(`${nombre}(`)));

/**
 * Las llaves foraneas de una sola columna de las seis tablas y de las columnas de organizador, y si las cubre un
 * indice de su tabla que empieza por esa columna (indkey[0]), parcial o no: la regla de 20260827140000. Las
 * compuestas quedan fuera.
 */
async function llaves(base: PGlite): Promise<Llave[]> {
  const { rows } = await base.query<Llave>(
    `select t.relname || '.' || a.attname as llave,
            exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indkey[0] = a.attnum) as cubierta
       from pg_constraint c
       join pg_class t on t.oid = c.conrelid
       join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
      where c.contype = 'f'
        and array_length(c.conkey, 1) = 1
        and (c.conrelid in (select ('public.' || x)::regclass from unnest($1::text[]) x)
             or (c.conrelid = 'public.communities'::regclass
                 and a.attname in ('organizador_id', 'organizador_verificado_por')))`, [TABLAS]);
  return [...rows].sort((a, b) => (a.llave < b.llave ? -1 : 1));
}

/** Una fila en cada tabla que leen o escriben las tres funciones. */
async function sembrar(base: PGlite): Promise<void> {
  const [owner, asistente, vetado] = [await nuevoPerfil(base), await nuevoPerfil(base), await nuevoPerfil(base)];
  const comunidad = await nuevaComunidad(base, owner, { privada: true });
  for (const persona of [asistente, vetado]) await nuevoMiembro(base, comunidad, persona);
  const evento = sola((await base.query<{ id: string }>(
    `insert into public.community_events (community_id, titulo, inicia_at, lugar_nombre)
     values ($1, 'Limpieza del parque', now() + interval '3 days', 'Parque del barrio') returning id`,
    [comunidad])).rows).id;
  await base.query("insert into public.community_event_rsvps (event_id, user_id) values ($1, $2)", [evento, asistente]);
  await comoUsuario(base, owner,
    () => base.query("select public.expulsar_miembro_comunidad($1, $2, true)", [comunidad, vetado]));
}
const contar = async (base: PGlite): Promise<unknown> => sola((await base.query(
  `select (select count(*)::int from public.community_event_rsvps) as asistencias,
          (select count(*)::int from public.community_bans) as vetos,
          (select count(*)::int from public.community_join_requests) as solicitudes,
          (select count(*)::int from public.community_members) as miembros`)).rows);

// --- Indices -------------------------------------------------------------------

test("cada llave foranea de una sola columna tiene un indice que empieza por ella", async () => {
  const base = await crearBaseSoloOrganizadores();
  try {
    // Que el alcance no se quede corto por un nombre mal escrito: son 15.
    const antes = await llaves(base);
    assert.equal(antes.length, 15, antes.map((l) => l.llave).join("\n"));
    assert.deepEqual(antes.filter((l) => !l.cubierta).map((l) => l.llave), LLAVES_QUE_CUBRE);
    const fotoAntes = await foto(base);

    await aplicar(base);

    const despues = await llaves(base);
    assert.deepEqual(despues.map((l) => l.llave), antes.map((l) => l.llave));
    assert.deepEqual(despues.filter((l) => !l.cubierta), []);
    // Suma esos nueve indices y no quita ninguno, y no toca otra funcion.
    const fotoDespues = await foto(base);
    assert.deepEqual(fotoDespues.indices, [...fotoAntes.indices, ...INDICES].sort());
    assert.deepEqual(ajenas(fotoDespues), ajenas(fotoAntes));
  } finally {
    await base.close();
  }
});

// --- El freno --------------------------------------------------------------------

test("el freno: sobre otra definicion la migracion no cambia nada y dice cual es", async () => {
  const sql = await migracion();
  // Va antes de cualquier cambio: arriba de el solo esta el lock_timeout.
  assert.equal(sinComentarios(sql.slice(0, sql.indexOf(await bloque("freno")))), "SET LOCAL lock_timeout = '5s';");

  const base = await crearBaseSoloOrganizadores();
  try {
    for (const { nombre, anterior, md5 } of FUNCIONES) {
      assert.equal(await md5DelCuerpo(base, anterior), md5, `el cuerpo de partida de ${nombre}`);
      const original = await definicion(base, anterior);
      const otra = original.replace("\nBEGIN\n", "\nBEGIN\n  -- Una linea de mas.\n");
      assert.notEqual(otra, original);
      await base.exec(otra);
      const vivo = await md5DelCuerpo(base, anterior);
      const antes = await foto(base);
      await esperaError(aplicar(base),
        new RegExp(`^FRENO: .*${escapar(anterior)}.*${vivo}.*${md5}.*sobre la definicion viva`));
      assert.deepEqual(await foto(base), antes, nombre);
      await base.exec(original);

      // Tambien se detiene si falta, si tiene otra firma, si hay otra sobrecarga o si no es SECURITY DEFINER.
      const otraFirma = `create function public.${nombre}(p_otra text) returns text language sql as 'select p_otra'`;
      const casos: readonly [string, RegExp][] = [
        [`drop function ${anterior}`, new RegExp(`^FRENO: public\\.${nombre} tiene 0 definiciones`)],
        [`drop function ${anterior}; ${otraFirma}`, new RegExp(`^FRENO: falta ${escapar(anterior)}`)],
        [otraFirma, new RegExp(`^FRENO: public\\.${nombre} tiene 2 definiciones`)],
        [`alter function ${anterior} security invoker`,
          new RegExp(`^FRENO: ${escapar(anterior)} no es SECURITY DEFINER`)],
      ];
      for (const [cambio, error] of casos) {
        await sinDejarHuella(base, async () => {
          await base.exec(cambio);
          await esperaError(base.exec(sql), error);
        });
      }
    }

    // Los mismos tres cuerpos guardados con saltos \r\n son los que espera: se aplica.
    for (const { anterior } of FUNCIONES) {
      await base.exec((await definicion(base, anterior)).replace(/\n/g, "\r\n"));
    }
    await aplicar(base);
  } finally {
    await base.close();
  }
});

test("el freno: aplicada otra vez, se detiene y no cambia nada", async () => {
  const antes = await foto(db);
  await esperaError(aplicar(db),
    /^FRENO: ya existe public\.asistentes_de_evento\(uuid, integer, timestamptz, uuid\).*ya esta aplicada.*reversion/);
  assert.deepEqual(await foto(db), antes);
  // Con una sola de las dos firmas nuevas tambien se detiene.
  const sql = await migracion();
  await sinDejarHuella(db, async () => {
    await db.exec("drop function public.asistentes_de_evento(uuid, integer, timestamptz, uuid)");
    await esperaError(db.exec(sql),
      /^FRENO: ya existe public\.vetados_de_comunidad\(uuid, integer, timestamptz, uuid\).*ya esta aplicada/);
  });
});

// --- La base antes que la web ------------------------------------------------------

test("la app llama por nombre y sin p_desde_user: asistentes por paginas, vetados y sacar", async () => {
  const [owner, a, b, c] = [await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];
  const comunidad = await nuevaComunidad(db, owner);
  for (const persona of [a, b, c]) await nuevoMiembro(db, comunidad, persona);
  const evento = sola((await db.query<{ id: string }>(
    `insert into public.community_events (community_id, titulo, inicia_at, lugar_nombre)
     values ($1, 'Limpieza del parque', now() + interval '3 days', 'Parque del barrio') returning id`,
    [comunidad])).rows).id;
  await db.query(
    `insert into public.community_event_rsvps (event_id, user_id, created_at)
     select $1, t.u, '2026-12-14 10:00:00.000001+00'::timestamptz + make_interval(secs => t.i)
       from unnest($2::uuid[]) with ordinality t(u, i)`, [evento, [a, b, c]]);
  const comoOwner = async <T>(sql: string, params: unknown[]): Promise<T[]> =>
    (await comoUsuario(db, owner, () => db.query<T>(sql, params))).rows;

  // acciones-eventos.ts: la primera pagina, y las siguientes con el created_at de la ultima fila.
  const primera = await comoOwner<{ user_id: string; desde: string }>(
    `select user_id, created_at::text as desde
       from public.asistentes_de_evento(p_event_id => $1, p_limite => $2)`, [evento, 2]);
  assert.deepEqual(primera.map((f) => f.user_id), [a, b]);
  const segunda = await comoOwner<{ user_id: string }>(
    "select user_id from public.asistentes_de_evento(p_event_id => $1, p_limite => $2, p_desde => $3)",
    [evento, 2, primera[1]?.desde]);
  assert.deepEqual(segunda.map((f) => f.user_id), [c]);

  // acciones-miembros.ts: sacar, con veto y sin el, y la lista de vetados.
  const sacar = (persona: string, vetar: boolean) => comoOwner<{ r: unknown }>(
    "select public.expulsar_miembro_comunidad(p_community_id => $1, p_user_id => $2, p_vetar => $3) as r",
    [comunidad, persona, vetar]);
  assert.deepEqual(await sacar(a, true), [{ r: { expulsado: true, vetado: true } }]);
  assert.deepEqual(await sacar(b, false), [{ r: { expulsado: true, vetado: false } }]);
  assert.deepEqual(
    await comoOwner("select user_id from public.vetados_de_comunidad(p_community_id => $1)", [comunidad]),
    [{ user_id: a }]);
});

test("una sola firma por nombre, SECURITY DEFINER, con su search_path y solo para authenticated", async () => {
  const { rows } = await db.query<{ nombre: string }>(
    `select p.proname as nombre, pg_get_function_arguments(p.oid) as args, l.lanname as lenguaje,
            p.provolatile::text as volatilidad, p.prosecdef as definer, p.proconfig as config,
            has_function_privilege('public', p.oid, 'EXECUTE') as publico,
            has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
            has_function_privilege('authenticated', p.oid, 'EXECUTE') as autenticado
       from pg_proc p join pg_language l on l.oid = p.prolang
      where p.pronamespace = 'public'::regnamespace and p.proname = any($1::text[])
      order by p.proname`, [FUNCIONES.map((f) => f.nombre)]);
  const cursor = "p_desde timestamp with time zone DEFAULT NULL::timestamp with time zone, "
    + "p_desde_user uuid DEFAULT NULL::uuid";
  const comunes = { lenguaje: "plpgsql", definer: true, publico: false, anon: false, autenticado: true };
  assert.deepEqual(rows, [
    { nombre: "asistentes_de_evento", args: `p_event_id uuid, p_limite integer DEFAULT 100, ${cursor}`,
      volatilidad: "s", config: ["search_path=public"], ...comunes },
    { nombre: "expulsar_miembro_comunidad", args: "p_community_id uuid, p_user_id uuid, p_vetar boolean DEFAULT true",
      volatilidad: "v", config: ['search_path=""'], ...comunes },
    { nombre: "vetados_de_comunidad", args: `p_community_id uuid, p_limite integer DEFAULT 50, ${cursor}`,
      volatilidad: "s", config: ['search_path=""'], ...comunes },
  ]);
});

test("expulsar_miembro_comunidad: fuera del sello de la rechazada, el cuerpo es el de 20261214120000", async () => {
  const SELLO = new RegExp(String.raw`GREATEST\(now\(\),\s*\(SELECT max\(r\.resolved_at\)\s+`
    + String.raw`FROM public\.community_join_requests r\s+WHERE r\.community_id = p_community_id\s+`
    + String.raw`AND r\.user_id\s+= p_user_id\) \+ interval '1 microsecond'\)`, "g");
  const cuerpo = async (archivo: string): Promise<string> => {
    const def = extraerFuncion(await readFile(archivo, "utf8"), "public.expulsar_miembro_comunidad");
    assert.ok(def !== null, `no encontre expulsar_miembro_comunidad en ${archivo}`);
    return def;
  };
  const nuevo = await cuerpo(MIGRACION_INDICES_Y_CURSORES);
  assert.equal(nuevo.match(SELLO)?.length, 1, "un solo sello");
  const plano = (sql: string): string => sql.replace(/\s+/g, " ").trim();
  assert.equal(plano(nuevo.replace(SELLO, "now()")), plano(await cuerpo(MIGRACION_ORGANIZADORES)));
});

// --- El verify ---------------------------------------------------------------------

/** Una funcion de relleno con esa cabecera: solo cuenta que exista. */
const relleno = (cabecera: string): string =>
  `create function public.${cabecera} returns table (user_id uuid) language sql as 'select null::uuid'`;
const [ASISTENTES_ANTERIOR, VETADOS_ANTERIOR] = [
  relleno("asistentes_de_evento(p_event_id uuid, p_limite integer default 100, p_desde timestamptz default null)"),
  relleno("vetados_de_comunidad(p_community_id uuid)"),
];

const MUTACIONES: readonly Mutacion[] = [
  // Cada funcion: una definicion, con su firma, SECURITY DEFINER, su search_path y sus permisos.
  ...FUNCIONES.flatMap(({ nombre, firma, ruta }): Mutacion[] => [
    { que: `falta ${nombre}`, sql: `drop function ${firma}`,
      error: new RegExp(`^VERIFY: public\\.${nombre} tiene 0 definiciones`) },
    { que: `otra sobrecarga de ${nombre}`, sql: relleno(`${nombre}(p_otra text)`),
      error: new RegExp(`^VERIFY: public\\.${nombre} tiene 2 definiciones`) },
    { que: `${nombre} con otra firma`, sql: `drop function ${firma}; ${relleno(`${nombre}(p_otra text)`)}`,
      error: new RegExp(`^VERIFY: falta ${escapar(firma)}`) },
    { que: `${nombre} sin SECURITY DEFINER`, sql: `alter function ${firma} security invoker`,
      error: new RegExp(`^VERIFY: ${escapar(firma)} no es SECURITY DEFINER`) },
    { que: `${nombre} sin search_path`, sql: `alter function ${firma} reset search_path`,
      error: new RegExp(`^VERIFY: ${escapar(firma)} no tiene ${escapar(ruta)}`) },
    { que: `${nombre} con otro search_path`, sql: `alter function ${firma} set search_path to 'auth'`,
      error: new RegExp(`^VERIFY: ${escapar(firma)} no tiene ${escapar(ruta)}`) },
    { que: `${nombre} para PUBLIC`, sql: `grant execute on function ${firma} to public`,
      error: new RegExp(`^VERIFY: PUBLIC ejecuta ${escapar(firma)}`) },
    { que: `${nombre} para anon`, sql: `grant execute on function ${firma} to anon`,
      error: new RegExp(`^VERIFY: anon ejecuta ${escapar(firma)}`) },
    { que: `${nombre} sin authenticated`, sql: `revoke execute on function ${firma} from authenticated`,
      error: new RegExp(`^VERIFY: authenticated no ejecuta ${escapar(firma)}`) },
  ]),
  // La firma de 20261214120000 no queda al lado de la nueva.
  { que: "la firma anterior de asistentes_de_evento", sql: ASISTENTES_ANTERIOR,
    error: /^VERIFY: public\.asistentes_de_evento tiene 2 definiciones/ },
  { que: "la firma anterior de vetados_de_comunidad", sql: VETADOS_ANTERIOR,
    error: /^VERIFY: public\.vetados_de_comunidad tiene 2 definiciones/ },
  // Una llave foranea sin indice en cada una de las seis tablas, y cada llave que cubre esta migracion sin el suyo:
  // el error nombra solo esa.
  ...TABLAS.map((tabla): Mutacion => ({
    que: `una llave nueva en ${tabla}`,
    sql: `alter table public.${tabla} add column revisado_por uuid references public.profiles(id)`,
    error: new RegExp(`^VERIFY: llaves foraneas sin un indice que empiece por ellas: ${tabla}\\.revisado_por$`),
  })),
  ...LLAVES_QUE_CUBRE.map((llave): Mutacion => {
    const [tabla, columna] = llave.split(".");
    return {
      que: `sin el indice de ${llave}`, sql: `drop index public.idx_${tabla}_${columna}`,
      error: new RegExp(`^VERIFY: llaves foraneas sin un indice que empiece por ellas: ${escapar(llave)}$`),
    };
  }),
  // Los indices, uno por uno: que esten, en su tabla, con sus columnas en orden, su predicato y validos.
  { que: "sin el indice de las paginas de asistentes", sql: "drop index public.idx_community_event_rsvps_evento",
    error: /^VERIFY: el indice public\.idx_community_event_rsvps_evento es ninguno/ },
  { que: "sin el indice de las paginas de vetados", sql: "drop index public.idx_community_bans_comunidad",
    error: /^VERIFY: el indice public\.idx_community_bans_comunidad es ninguno/ },
  { que: "el mismo nombre con otro orden de columnas",
    sql: `drop index public.idx_community_bans_comunidad;
      create index idx_community_bans_comunidad on public.community_bans (community_id, user_id, created_at)`,
    error: /^VERIFY: el indice public\.idx_community_bans_comunidad es community_bans \(community_id, user_id, created_at\) / },
  { que: "el mismo nombre en otra columna",
    sql: `alter index public.idx_community_bans_vetado_por rename to otro_nombre;
      create index idx_community_bans_vetado_por on public.community_bans (created_at)`,
    error: /^VERIFY: el indice public\.idx_community_bans_vetado_por es community_bans \(created_at\) / },
  { que: "el mismo nombre en otra tabla",
    sql: `drop index public.idx_community_event_rsvps_evento;
      create index idx_community_event_rsvps_evento on public.community_bans (community_id, created_at, user_id)`,
    error: /^VERIFY: el indice public\.idx_community_event_rsvps_evento es community_bans / },
  { que: "un parcial sin su predicado",
    sql: `drop index public.idx_communities_organizador_id;
      create index idx_communities_organizador_id on public.communities (organizador_id)`,
    error: /^VERIFY: el indice public\.idx_communities_organizador_id es communities \(organizador_id\) y debe ser / },
  { que: "un predicado de mas",
    sql: `drop index public.idx_community_event_rsvps_evento;
      create index idx_community_event_rsvps_evento on public.community_event_rsvps (event_id, created_at, user_id)
        where created_at > '2026-12-14'`,
    error: /^VERIFY: el indice public\.idx_community_event_rsvps_evento es community_event_rsvps \(.*\) where / },
  { que: "un indice sin validar",
    sql: `update pg_index set indisvalid = false
      where indexrelid = 'public.idx_community_event_rsvps_evento'::regclass`,
    error: /^VERIFY: el indice public\.idx_community_event_rsvps_evento es .* no valido/ },
];

test("el verify nombra cada desvio", async () => {
  const verify = await bloque("verify");
  await db.exec(verify);
  for (const { que, sql, error } of MUTACIONES) {
    try {
      await sinDejarHuella(db, async () => {
        await db.exec(sql);
        await esperaError(db.exec(verify), error);
      });
    } catch (e) {
      throw new Error(`${que}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    }
  }
  // Mira solo lo de organizadores: una llave sin indice de otra tabla, o de otra columna de communities, no lo detiene.
  await sinDejarHuella(db, async () => {
    await db.exec(`alter table public.community_members add column revisado_por uuid references public.profiles(id);
      alter table public.communities add column revisada_por uuid references public.profiles(id)`);
    await db.exec(verify);
  });
  await db.exec(verify);
});

// --- La reversion --------------------------------------------------------------------

test("aplicar y revertir deja las funciones y los indices como estaban, sin borrar datos", async () => {
  const base = await crearBaseSoloOrganizadores();
  try {
    const antes = await foto(base);
    await aplicar(base);
    const conMigracion = await foto(base);
    assert.notDeepEqual(conMigracion, antes);
    await sembrar(base);
    const filas = await contar(base);

    await revertir(base);
    assert.deepEqual(await foto(base), antes);
    for (const { anterior, md5 } of FUNCIONES) assert.equal(await md5DelCuerpo(base, anterior), md5, anterior);
    assert.deepEqual(await contar(base), filas);

    // Revertir otra vez no falla ni cambia nada, y la migracion se vuelve a aplicar igual.
    await revertir(base);
    assert.deepEqual(await foto(base), antes);
    await aplicar(base);
    assert.deepEqual(await foto(base), conMigracion);
    assert.deepEqual(await contar(base), filas);
  } finally {
    await base.close();
  }
});

test("la reversion tambien parte de una version anterior de la migracion", async () => {
  const base = await crearBaseSoloOrganizadores();
  try {
    const antes = await foto(base);
    // Las dos firmas nuevas con otro cuerpo, otra definicion de sacar y los nueve indices, sin las firmas anteriores.
    const sacar = await definicion(base, "public.expulsar_miembro_comunidad(uuid, uuid, boolean)");
    const otroSacar = sacar.replace("\nBEGIN\n", "\nBEGIN\n  -- Una linea de mas.\n");
    assert.notEqual(otroSacar, sacar);
    const cursor = "p_desde timestamptz default null, p_desde_user uuid default null";
    await base.exec([
      "drop function public.asistentes_de_evento(uuid, integer, timestamptz)",
      relleno(`asistentes_de_evento(p_event_id uuid, p_limite integer default 100, ${cursor})`),
      "drop function public.vetados_de_comunidad(uuid)",
      relleno(`vetados_de_comunidad(p_community_id uuid, p_limite integer default 50, ${cursor})`),
      otroSacar,
      ...INDICES,
    ].join(";\n"));
    await esperaError(aplicar(base), /^FRENO: ya existe /);

    await revertir(base);
    assert.deepEqual(await foto(base), antes);
    await aplicar(base);
  } finally {
    await base.close();
  }
});

test("la reversion se detiene y nombra lo que quede de la migracion", async () => {
  const comprobacion = await bloque("verify_rollback", REVERSION);
  const base = await crearBaseSoloOrganizadores();
  try {
    await base.exec(comprobacion);
    const casos: [string, RegExp][] = [];
    for (const { nombre, anterior, firma } of FUNCIONES) {
      const otra = (await definicion(base, anterior)).replace("\nBEGIN\n", "\nBEGIN\n  -- Una linea de mas.\n");
      casos.push([otra, new RegExp(`^VERIFY ROLLBACK: ${escapar(anterior)} no es la de 20261214120000`)]);
      casos.push([`drop function ${anterior}`, new RegExp(`^VERIFY ROLLBACK: ${escapar(anterior)} no es la de `)]);
      if (firma === anterior) continue;
      casos.push([relleno(`${nombre}${firma.slice(firma.indexOf("("))}`),
        new RegExp(`^VERIFY ROLLBACK: queda ${escapar(firma)}$`)]);
    }
    for (const indice of INDICES) {
      casos.push([indice, new RegExp(`^VERIFY ROLLBACK: quedan los indices ${indice.split(" ")[2]}$`)]);
    }
    assert.equal(casos.length, 17);
    for (const [cambio, error] of casos) {
      await sinDejarHuella(base, async () => {
        await base.exec(cambio);
        await esperaError(base.exec(comprobacion), error);
      });
    }
  } finally {
    await base.close();
  }
});
