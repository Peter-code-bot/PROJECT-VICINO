/**
 * Lo que las pruebas de base sacan de supabase/migrations. Es .mjs porque los arneses corren con node a secas.
 *
 * Cada una arma su base con una lista de migraciones. Si otra vuelve a escribir una de sus funciones y nadie la suma, la prueba sigue en
 * verde con la de antes: sinCargar es lo que lo dice.
 */
import fs from "node:fs";

const CARPETA = new URL("../../supabase/migrations/", import.meta.url);
const ESCRIBE = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:"?(\w+)"?\.)?"?(\w+)"?\s*\(/gi;
const BLOQUE = /\bDO\s+(\$\w*\$)[\s\S]*?\1/gi;
const NOMBRADA = /(?<!')'(?:(\w+)\.(\w+)\([^']*\)|(\w+_\w+))'(?!')/g;
/** Al empezar una instruccion: no el de un GRANT ni el de un texto. */
const EJECUTA = /(?:^|;|\b(?:BEGIN|THEN|ELSE|LOOP)\b)\s*EXECUTE\s/im;

/** @param {string} migracion su nombre, sin .sql */
const leer = (migracion) => fs.readFileSync(new URL(`${migracion}.sql`, CARPETA), "utf8");

/**
 * La otra forma de escribirlas: un bloque pide la instalada con pg_get_functiondef, le cambia unas lineas y la ejecuta. Ahi cada una va
 * entre comillas: 'esquema.funcion(...)' o, si es de public, a veces solo 'su_nombre'.
 * @param {string} sql
 */
const lasQueCambia = (sql) =>
  [...sql.matchAll(BLOQUE)]
    .filter(([bloque]) => /\bpg_get_functiondef\s*\(/i.test(bloque) && EJECUTA.test(bloque))
    .flatMap(([bloque]) => [...bloque.matchAll(NOMBRADA)]);

/**
 * Las funciones que escribe una migracion, con su esquema: enteras, o a partir de la instalada.
 * @param {string} migracion
 * @returns {string[]}
 */
export const funcionesQueEscribe = (migracion) => {
  const sql = leer(migracion);
  return [...sql.matchAll(ESCRIBE), ...lasQueCambia(sql)]
    .map(([, esquema = "public", nombre, suelta]) => `${esquema}.${nombre ?? suelta}`.toLowerCase());
};

/**
 * Las migraciones que escriben alguna de esas funciones y no se cargaron.
 * @param {readonly string[]} cargadas
 * @param {(funcion: string) => boolean} seProbo
 * @returns {string[]}
 */
export const sinCargar = (cargadas, seProbo) =>
  fs.readdirSync(CARPETA)
    .filter((archivo) => archivo.endsWith(".sql"))
    .map((archivo) => archivo.slice(0, -".sql".length))
    .filter((migracion) => !cargadas.includes(migracion) && funcionesQueEscribe(migracion).some(seProbo));

/**
 * Una sola funcion, tal cual esta en esa migracion: para lo que se usa sin aplicarla entera.
 * @param {string} migracion
 * @param {string} nombre con su esquema
 * @returns {string}
 */
export function funcionDe(migracion, nombre) {
  const patron = String.raw`CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+${nombre.replace(".", "[.]")}\s*\([\s\S]*?\sAS\s+(\$\w*\$)[\s\S]*?\1;`;
  const definicion = new RegExp(patron, "i").exec(leer(migracion));
  if (!definicion) throw new Error(`${migracion} no escribe ${nombre}`);
  return definicion[0];
}
