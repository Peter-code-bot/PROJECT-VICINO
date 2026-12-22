/**
 * Migracion "al eliminar" (20261222235000) como migracion, encima de la de indices y cursores (20261221234500), con las
 * funciones REALES de comunidades cargadas en PGlite (scripts/lib/pglite-comunidades.ts):
 * - cambia cuatro funciones y nada mas, y fuera de lo suyo el cuerpo es el de antes;
 * - DO $freno$: se aplica solo sobre las definiciones que espera; sobre otras no cambia nada y dice cual es;
 * - DO $verify$ nombra cada desvio;
 * - la reversion (docs/rollback/20261222235000_comunidades_al_eliminar_rollback.sql) deja las funciones como estaban.
 * Que responde cada funcion: test-comunidades-al-eliminar-sql.ts.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-al-eliminar-migracion-sql.ts
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, crearBaseConIndicesYCursores, crearBaseConOrganizadores, esperaError, extraerFuncion,
  MIGRACION_AL_ELIMINAR, nuevaComunidad, nuevoMiembro, nuevoPerfil } from "./lib/pglite-comunidades";

const REVERSION = "docs/rollback/20261222235000_comunidades_al_eliminar_rollback.sql";
const BASE = "supabase/migrations/20260912200000_comunidades_base.sql";
const VISIBILIDAD = "supabase/migrations/20260912230000_comunidades_visibilidad_solicitudes_moderadores_centro.sql";
const CORRECCIONES = "supabase/migrations/20260912240000_comunidades_correcciones.sql";

interface Funcion {
  nombre: string; firma: string; args: string; volatilidad: string; md5: string;
  /** La migracion que la definio por ultima vez antes de esta. */
  fuente: string;
}
interface Mutacion { que: string; sql: string; error: RegExp }

/** Las cuatro funciones, con el md5 del cuerpo de partida (el de produccion el 22-dic-2026). */
const FUNCIONES: readonly Funcion[] = [
  { nombre: "archivar_comunidad", firma: "public.archivar_comunidad(uuid)", args: "p_community_id uuid",
    volatilidad: "v", md5: "df792a2e9bf8f15ee31cb8d5948b9c76", fuente: BASE },
  { nombre: "mis_solicitudes_union", firma: "public.mis_solicitudes_union()", args: "",
    volatilidad: "s", md5: "cd1cbe74f851945e774c4bae6d2a15ce", fuente: VISIBILIDAD },
  { nombre: "nombrar_moderador_comunidad", firma: "public.nombrar_moderador_comunidad(uuid, uuid)",
    args: "p_community_id uuid, p_user_id uuid", volatilidad: "v", md5: "064762352155607eb5a90413dfa6151e",
    fuente: CORRECCIONES },
  { nombre: "quitar_moderador_comunidad", firma: "public.quitar_moderador_comunidad(uuid, uuid)",
    args: "p_community_id uuid, p_user_id uuid", volatilidad: "v", md5: "bdf8d413034ed7e345a0fb82f5487a97",
    fuente: VISIBILIDAD },
];
/** Lo que las cuatro usan y no estaba en sus cuerpos de antes. */
const DEPENDENCIAS: readonly string[] = [
  "vicino_guard.cuenta_suspendida()", "vicino_guard.bloqueados_conmigo()",
  "public.comunidad_evento_fin(timestamptz, timestamptz)",
  "public.comunidad_notifica_varios(uuid[], text, text, text, jsonb)",
];

let db: PGlite;
before(async () => { db = await crearBaseConOrganizadores(); });
after(async () => { await db?.close(); });

// --- Ayudantes de esta prueba (los de test-comunidades-indices-cursores-sql.ts) -------------

const escapar = (texto: string): string => texto.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** El SQL sin las lineas de comentario ni las vacias. */
const sinComentarios = (sql: string): string =>
  sql.split(/\r?\n/).filter((l) => l.trim() !== "" && !l.trimStart().startsWith("--")).join("\n");
/** La unica fila de un resultado. */
function sola<T>(rows: T[]): T {
  assert.equal(rows.length, 1, "se esperaba exactamente una fila");
  return rows[0] as T;
}
const definicion = async (base: PGlite, firma: string): Promise<string> =>
  sola((await base.query<{ d: string }>("select pg_get_functiondef($1::regprocedure) as d", [firma])).rows).d;
/** El md5 del cuerpo vivo, con la formula del freno (sin el \r de los saltos). */
const md5DelCuerpo = async (base: PGlite, firma: string): Promise<string> =>
  sola((await base.query<{ m: string }>(
    "select md5(replace(p.prosrc, chr(13) || chr(10), chr(10))) as m from pg_proc p where p.oid = $1::regprocedure",
    [firma])).rows).m;
/** La misma definicion con una linea de comentario de mas al empezar el cuerpo. */
function conOtraLinea(def: string): string {
  const otra = def.replace(/\nBEGIN(\r?)\n/, "\nBEGIN$1\n  -- Una linea de mas.\n");
  assert.notEqual(otra, def);
  return otra;
}

const migracion = (): Promise<string> => readFile(MIGRACION_AL_ELIMINAR, "utf8");
/** Aplica la migracion como apply-migration.mjs: el archivo entero en una transaccion. */
async function aplicar(base: PGlite): Promise<void> {
  const sql = await migracion();
  await base.transaction(async (tx) => { await tx.exec(sql); });
}
/** Corre la reversion, que trae su BEGIN y su COMMIT. */
const revertir = async (base: PGlite): Promise<void> => { await base.exec(await readFile(REVERSION, "utf8")); };

/** El bloque `DO $<etiqueta>$ ... $<etiqueta>$;` de un archivo, el que empieza una linea. */
async function bloque(etiqueta: string, archivo: string = MIGRACION_AL_ELIMINAR): Promise<string> {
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
/** Cada funcion de public y de vicino_guard, una linea por funcion: definicion, comentario y permisos. */
async function foto(base: PGlite): Promise<string[]> {
  const { rows } = await base.query<{ f: string }>(
    `select p.oid::regprocedure::text || ' | ' || md5(replace(pg_get_functiondef(p.oid), chr(13), '')) || ' | '
            || md5(coalesce(replace(obj_description(p.oid, 'pg_proc'), chr(13), ''), '')) || ' | '
            || coalesce((select string_agg(x::text, ',' order by x::text) from unnest(p.proacl) x), '') as f
       from pg_proc p
      where p.pronamespace in ('public'::regnamespace, 'vicino_guard'::regnamespace) and p.prokind in ('f', 'p')`);
  return rows.map((r) => r.f).sort();
}
/** Pone el comentario que cada una de las cuatro tenia en su migracion: el arnes carga solo la definicion. */
async function comentar(base: PGlite): Promise<void> {
  for (const { firma, fuente } of FUNCIONES) {
    const comentarios = (await readFile(fuente, "utf8"))
      .match(new RegExp(String.raw`^comment on function ${escapar(firma)} is\s+'(?:[^']|'')*';`, "gm"));
    assert.ok(comentarios !== null, `${fuente} no comenta ${firma}`);
    await base.exec(comentarios.at(-1) ?? "");
  }
}
const ajenas = (f: string[]): string[] => f.filter((l) => !FUNCIONES.some(({ nombre }) => l.startsWith(`${nombre}(`)));

// --- Que cambia ----------------------------------------------------------------------

test("cambia esas cuatro funciones y ninguna otra, con la misma firma y los mismos permisos", async () => {
  const base = await crearBaseConIndicesYCursores();
  try {
    const antes = await foto(base);
    await aplicar(base);
    const despues = await foto(base);
    assert.deepEqual(ajenas(despues), ajenas(antes));
    assert.equal(despues.length, antes.length);
    assert.equal(despues.filter((l) => !antes.includes(l)).length, FUNCIONES.length);
  } finally {
    await base.close();
  }
  const { rows } = await db.query(
    `select p.proname as nombre, pg_get_function_arguments(p.oid) as args, p.provolatile::text as volatilidad,
            p.prosecdef as definer, p.proconfig as config,
            has_function_privilege('public', p.oid, 'EXECUTE') as publico,
            has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
            has_function_privilege('authenticated', p.oid, 'EXECUTE') as autenticado
       from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.proname = any($1::text[]) order by p.proname`,
    [FUNCIONES.map((f) => f.nombre)]);
  assert.deepEqual(rows, FUNCIONES.map(({ nombre, args, volatilidad }) => ({ nombre, args, volatilidad, definer: true,
    config: ["search_path=public"], publico: false, anon: false, autenticado: true })));
});

test("fuera de lo suyo, las tres que casi no cambian son las de antes", async () => {
  const plano = (sql: string): string => sql.replace(/\s+/g, " ").trim();
  const GUARDIA = "IF (SELECT vicino_guard.cuenta_suspendida()) THEN "
    + "RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501'; END IF; ";
  const FILTRO = "AND NOT (r.status = 'pendiente' AND (c.archived_at IS NOT NULL OR c.is_hidden)) ";
  const cuerpo = async (archivo: string, nombre: string): Promise<string> => {
    const def = extraerFuncion(await readFile(archivo, "utf8"), `public.${nombre}`);
    assert.ok(def !== null, `no encontre ${nombre} en ${archivo}`);
    return def;
  };
  for (const { nombre, fuente } of FUNCIONES.filter((f) => f.nombre !== "archivar_comunidad")) {
    const suyo = nombre === "mis_solicitudes_union" ? FILTRO : GUARDIA;
    const vieja = await cuerpo(fuente, nombre);
    const partes = plano(await cuerpo(MIGRACION_AL_ELIMINAR, nombre)).split(suyo);
    assert.equal(partes.length, 2, `${nombre}: lo suyo, una sola vez`);
    assert.equal(partes.join(""), plano(vieja), nombre);
  }
});

// --- El freno --------------------------------------------------------------------------

test("el freno: sobre otra definicion la migracion no cambia nada y dice cual es", async () => {
  const sql = await migracion();
  assert.equal(sinComentarios(sql.slice(0, sql.indexOf(await bloque("freno")))), "", "el freno va antes que todo");

  const base = await crearBaseConIndicesYCursores();
  try {
    for (const { nombre, firma, md5 } of FUNCIONES) {
      assert.equal(await md5DelCuerpo(base, firma), md5, `el cuerpo de partida de ${nombre}`);
      const original = await definicion(base, firma);
      await base.exec(conOtraLinea(original));
      const vivo = await md5DelCuerpo(base, firma);
      const antes = await foto(base);
      await esperaError(aplicar(base), new RegExp(`^FRENO: .*${escapar(firma)}.*${vivo}.*${md5}`));
      assert.deepEqual(await foto(base), antes, nombre);
      await base.exec(original);

      const otraFirma = `create function public.${nombre}(p_otra text) returns text language sql as 'select p_otra'`;
      const casos: readonly [string, RegExp][] = [
        [`drop function ${firma}`, new RegExp(`^FRENO: public\\.${nombre} tiene 0 definiciones`)],
        [`drop function ${firma}; ${otraFirma}`, new RegExp(`^FRENO: falta ${escapar(firma)}`)],
        [otraFirma, new RegExp(`^FRENO: public\\.${nombre} tiene 2 definiciones`)],
        [`alter function ${firma} security invoker`, new RegExp(`^FRENO: ${escapar(firma)} no es SECURITY DEFINER`)],
      ];
      for (const [cambio, error] of casos) {
        await sinDejarHuella(base, async () => {
          await base.exec(cambio);
          await esperaError(base.exec(sql), error);
        });
      }
    }
    for (const dependencia of DEPENDENCIAS) {
      await sinDejarHuella(base, async () => {
        await base.exec(`drop function ${dependencia} cascade`);
        await esperaError(base.exec(sql), new RegExp(`^FRENO: falta ${escapar(dependencia)}`));
      });
    }

    // Los mismos cuatro cuerpos guardados con saltos \r\n, o con \n, son los que espera: se aplica.
    for (const [i, { firma }] of FUNCIONES.entries()) {
      const conSaltosUnix = (await definicion(base, firma)).replace(/\r\n/g, "\n");
      await base.exec(i % 2 === 0 ? conSaltosUnix : conSaltosUnix.replace(/\n/g, "\r\n"));
    }
    await aplicar(base);
  } finally {
    await base.close();
  }
});

test("el freno: aplicada otra vez, se detiene y no cambia nada", async () => {
  const antes = await foto(db);
  await esperaError(aplicar(db), /^FRENO: el cuerpo vivo de public\.archivar_comunidad\(uuid\).*ya esta aplicada/);
  assert.deepEqual(await foto(db), antes);
});

// --- El verify --------------------------------------------------------------------------

const MUTACIONES: readonly Mutacion[] = FUNCIONES.flatMap(({ nombre, firma }): Mutacion[] => {
  const otra = `create function public.${nombre}(p_otra text) returns text language sql as 'select p_otra'`;
  const f = escapar(firma);
  return [
    { que: `falta ${nombre}`, sql: `drop function ${firma}`,
      error: new RegExp(`^VERIFY: public\\.${nombre} tiene 0 definiciones`) },
    { que: `otra sobrecarga de ${nombre}`, sql: otra,
      error: new RegExp(`^VERIFY: public\\.${nombre} tiene 2 definiciones`) },
    { que: `${nombre} con otra firma`, sql: `drop function ${firma}; ${otra}`,
      error: new RegExp(`^VERIFY: falta ${f}`) },
    { que: `${nombre} sin SECURITY DEFINER`, sql: `alter function ${firma} security invoker`,
      error: new RegExp(`^VERIFY: ${f} no es SECURITY DEFINER`) },
    { que: `${nombre} sin search_path`, sql: `alter function ${firma} reset search_path`,
      error: new RegExp(`^VERIFY: ${f} no tiene search_path=public`) },
    { que: `${nombre} para PUBLIC`, sql: `grant execute on function ${firma} to public`,
      error: new RegExp(`^VERIFY: PUBLIC ejecuta ${f}`) },
    { que: `${nombre} para anon`, sql: `grant execute on function ${firma} to anon`,
      error: new RegExp(`^VERIFY: anon ejecuta ${f}`) },
    { que: `${nombre} sin authenticated`, sql: `revoke execute on function ${firma} from authenticated`,
      error: new RegExp(`^VERIFY: authenticated no ejecuta ${f}`) },
  ];
});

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
  await db.exec(verify);
});

// --- La reversion ------------------------------------------------------------------------

test("aplicar y revertir deja las funciones como estaban, sin tocar datos", async () => {
  const base = await crearBaseConIndicesYCursores();
  try {
    await comentar(base);
    const antes = await foto(base);
    await aplicar(base);
    const conMigracion = await foto(base);

    // Una comunidad eliminada con la migracion: su evento queda cancelado y con su aviso.
    const [owner, ana] = [await nuevoPerfil(base), await nuevoPerfil(base)];
    const comunidad = await nuevaComunidad(base, owner);
    await nuevoMiembro(base, comunidad, ana);
    const { id } = sola((await base.query<{ id: string }>(
      `insert into public.community_events (community_id, titulo, inicia_at, lugar_nombre)
       values ($1, 'Bazar', now() + interval '3 days', 'Parque del barrio') returning id`, [comunidad])).rows);
    await base.query("insert into public.community_event_rsvps (event_id, user_id) values ($1, $2)", [id, ana]);
    await comoUsuario(base, owner, () => base.query("select public.archivar_comunidad($1)", [comunidad]));
    const datos = async () => (await base.query(
      `select (select cancelado_at::text from public.community_events where id = $1) as cancelado,
              (select archived_at::text from public.communities where id = $2) as archivada,
              (select count(*)::int from public.notifications) as avisos,
              (select count(*)::int from public.community_event_rsvps) as asistencias`, [id, comunidad])).rows;
    const filas = await datos();

    await revertir(base);
    assert.deepEqual(await foto(base), antes);
    for (const { firma, md5 } of FUNCIONES) assert.equal(await md5DelCuerpo(base, firma), md5, firma);
    assert.deepEqual(await datos(), filas);

    // Revertir otra vez no cambia nada, y la migracion se vuelve a aplicar igual.
    await revertir(base);
    assert.deepEqual(await foto(base), antes);
    await aplicar(base);
    assert.deepEqual(await foto(base), conMigracion);
  } finally {
    await base.close();
  }
});

test("la reversion se detiene y nombra la funcion que no quedo como antes", async () => {
  const comprobacion = await bloque("verify_rollback", REVERSION);
  const base = await crearBaseConIndicesYCursores();
  try {
    await base.exec(comprobacion);
    for (const { firma } of FUNCIONES) {
      for (const cambio of [conOtraLinea(await definicion(base, firma)), `drop function ${firma}`]) {
        await sinDejarHuella(base, async () => {
          await base.exec(cambio);
          await esperaError(base.exec(comprobacion), new RegExp(`^VERIFY ROLLBACK: ${escapar(firma)} no es la de antes`));
        });
      }
    }
  } finally {
    await base.close();
  }
});
