/**
 * Ayudantes para probar en PGlite una migracion que cambia funciones: aplicarla y revertirla enteras, sacar sus bloques
 * DO (freno y verify) y comparar todas las funciones de antes y de despues. Las rutas van desde la raiz del repo.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";

/** La unica fila de un resultado. */
export function sola<T>(rows: T[]): T {
  assert.equal(rows.length, 1, "se esperaba exactamente una fila");
  return rows[0] as T;
}

/** El texto, listo para ir dentro de una expresion regular. */
export const escapar = (texto: string): string => texto.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** El SQL sin las lineas de comentario ni las vacias. */
export const sinComentarios = (sql: string): string =>
  sql.split(/\r?\n/).filter((l) => l.trim() !== "" && !l.trimStart().startsWith("--")).join("\n");

/** El SQL en una linea y con un solo espacio entre palabras. */
export const enUnaLinea = (sql: string): string => sinComentarios(sql).replace(/\s+/g, " ").trim();

export const definicion = async (base: PGlite, firma: string): Promise<string> =>
  sola((await base.query<{ d: string }>("select pg_get_functiondef($1::regprocedure) as d", [firma])).rows).d;

/** El md5 del cuerpo vivo, con la formula del freno (sin el \r de los saltos). */
export const md5DelCuerpo = async (base: PGlite, firma: string): Promise<string> =>
  sola((await base.query<{ m: string }>(
    "select md5(replace(p.prosrc, chr(13) || chr(10), chr(10))) as m from pg_proc p where p.oid = $1::regprocedure",
    [firma])).rows).m;

/** La misma definicion con una linea de comentario de mas al empezar el cuerpo. */
export function conOtraLinea(def: string): string {
  const otra = def.replace(/\nBEGIN(\r?)\n/, "\nBEGIN$1\n  -- Una linea de mas.\n");
  assert.notEqual(otra, def);
  return otra;
}

/** Aplica la migracion como apply-migration.mjs: el archivo entero en una transaccion. */
export async function aplicar(base: PGlite, migracion: string): Promise<void> {
  const sql = await readFile(migracion, "utf8");
  await base.transaction(async (tx) => { await tx.exec(sql); });
}

/** Corre una reversion, que trae su BEGIN y su COMMIT. */
export const revertir = async (base: PGlite, reversion: string): Promise<void> => {
  await base.exec(await readFile(reversion, "utf8"));
};

/** El bloque `DO $<etiqueta>$ ... $<etiqueta>$;` de un archivo, el que empieza una linea. */
export async function bloque(archivo: string, etiqueta: string): Promise<string> {
  const sql = await readFile(archivo, "utf8");
  const marca = `$${etiqueta}$`;
  const inicio = sql.search(new RegExp(String.raw`^DO \$${etiqueta}\$\s*$`, "m"));
  assert.ok(inicio >= 0, `${archivo} no tiene el bloque DO ${marca}`);
  const fin = sql.indexOf(`${marca};`, inicio + 3 + marca.length);
  assert.ok(fin > inicio, `el bloque DO ${marca} no cierra`);
  return sql.slice(inicio, fin + marca.length + 1);
}

/** Corre `fn` dentro de una transaccion que siempre se deshace. */
export async function sinDejarHuella(base: PGlite, fn: () => Promise<void>): Promise<void> {
  await base.exec("begin");
  try {
    await fn();
  } finally {
    await base.exec("rollback");
  }
}

/** Cada funcion de public y de vicino_guard, una linea por funcion: definicion, comentario y permisos. */
export async function foto(base: PGlite): Promise<string[]> {
  const { rows } = await base.query<{ f: string }>(
    `select p.oid::regprocedure::text || ' | ' || md5(replace(pg_get_functiondef(p.oid), chr(13), '')) || ' | '
            || md5(coalesce(replace(obj_description(p.oid, 'pg_proc'), chr(13), ''), '')) || ' | '
            || coalesce((select string_agg(x::text, ',' order by x::text) from unnest(p.proacl) x), '') as f
       from pg_proc p
      where p.pronamespace in ('public'::regnamespace, 'vicino_guard'::regnamespace) and p.prokind in ('f', 'p')`);
  return rows.map((r) => r.f).sort();
}

/** Pone a una funcion el comentario que trae su migracion: el arnes carga solo la definicion. */
export async function comentar(base: PGlite, firma: string, migracion: string): Promise<void> {
  const comentarios = (await readFile(migracion, "utf8"))
    .match(new RegExp(String.raw`^comment on function ${escapar(firma)} is\s+'(?:[^']|'')*';`, "gm"));
  assert.ok(comentarios !== null, `${migracion} no comenta ${firma}`);
  await base.exec(comentarios.at(-1) ?? "");
}
