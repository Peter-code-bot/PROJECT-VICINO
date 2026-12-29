/** Pago al recibir: el contrato compartido entre los tres carriles (T-30).
 * - Cada HINT literal de las migraciones de pagos esta en HINTS_PAGOS (Edge) y
 *   tiene mensaje en MENSAJES_PAGOS (web); cada hint de Edge tiene mensaje.
 * - TRANSICIONES de TS coincide en los 81 pares con pagos_transicion_valida,
 *   cargada sola en un PGlite.
 * - Cada RPC que llaman las Edge Functions existe en las migraciones y recibe
 *   esos argumentos.
 * - Ninguna pantalla de pagos ni aviso de las migraciones usa una palabra
 *   prohibida.
 * Corre con `pnpm exec tsx scripts/test-pagos-contrato.ts`. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

import { HINTS_PAGOS, HINTS_SQL } from "../supabase/functions/_shared/pagos/contrato.ts";
import { ESTADOS_ORDEN, transicionValida } from "../supabase/functions/_shared/pagos/transiciones.ts";
import type { EstadoOrden } from "../supabase/functions/_shared/pagos/tipos.ts";
import { MENSAJES_PAGOS } from "../apps/web/lib/pagos/errores.ts";

const RAIZ = join(__dirname, "..");
const MIGRACIONES = join(RAIZ, "supabase/migrations");
const REVERSAS = join(RAIZ, "docs/rollback");
const archivosPagos = readdirSync(MIGRACIONES)
  .filter((f) => /^\d{14}_pagos_\w+\.sql$/.test(f))
  .sort();

let fallas = 0;
async function prueba(nombre: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`PASS ${nombre}`);
  } catch (e) {
    fallas++;
    console.log(`FAIL ${nombre}`);
    console.log(e instanceof Error ? e.message : e);
  }
}

function sinAcentos(t: string): string {
  return t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

function archivosDe(dir: string): string[] {
  const ruta = join(RAIZ, dir);
  try {
    statSync(ruta);
  } catch {
    return [];
  }
  const fuera: string[] = [];
  for (const n of readdirSync(ruta)) {
    const p = join(ruta, n);
    if (statSync(p).isDirectory()) fuera.push(...archivosDe(join(dir, n)));
    else if (/\.(ts|tsx)$/.test(n) && !n.includes(".test.")) fuera.push(join(dir, n));
  }
  return fuera;
}

async function main() {
  await prueba("cada migracion de pagos trae su reversa", () => {
    assert.ok(archivosPagos.length >= 7, archivosPagos.join(", "));
    const reversas = new Set(readdirSync(REVERSAS));
    assert.deepEqual(archivosPagos.filter((f) => !reversas.has(f.replace(/\.sql$/, "_rollback.sql"))), []);
  });

  const hintsSql = new Set<string>();
  for (const f of archivosPagos) {
    const sql = readFileSync(join(MIGRACIONES, f), "utf8");
    for (const m of sql.matchAll(/HINT\s*=\s*'([a-z_]+)'/g)) hintsSql.add(m[1]);
    // pagos_motivo_no_elegible devuelve el hint que crear_orden_protegida lanza.
    const motivo = sql.match(/FUNCTION public\.pagos_motivo_no_elegible[\s\S]*?\$\$[\s\S]*?\$\$;/);
    if (motivo) for (const m of motivo[0].matchAll(/RETURN '([a-z_]+)'/g)) hintsSql.add(m[1]);
  }

  await prueba("cada hint de las migraciones esta en el contrato de Edge", () => {
    const faltan = [...hintsSql].filter((h) => !HINTS_PAGOS.includes(h));
    assert.deepEqual(faltan, []);
  });

  await prueba("cada hint del SQL en Edge sale de alguna migracion", () => {
    const sobran = HINTS_SQL.filter((h) => !hintsSql.has(h));
    assert.deepEqual(sobran, []);
  });

  await prueba("cada hint del contrato tiene mensaje en la web, y al reves", () => {
    const mensajes = Object.keys(MENSAJES_PAGOS);
    const sinMensaje = HINTS_PAGOS.filter((h) => !mensajes.includes(h));
    const sinHint = mensajes.filter((h) => !HINTS_PAGOS.includes(h) && h !== "error_interno");
    assert.deepEqual({ sinMensaje, sinHint }, { sinMensaje: [], sinHint: [] });
  });

  await prueba("TRANSICIONES coincide con pagos_transicion_valida en los 81 pares", async () => {
    // La ultima definicion: es la que queda viva.
    const m = archivosPagos.flatMap((f) => [...readFileSync(join(MIGRACIONES, f), "utf8")
      .matchAll(/CREATE (?:OR REPLACE )?FUNCTION public\.pagos_transicion_valida[\s\S]*?\$\$[\s\S]*?\$\$;/g)]).at(-1);
    assert.ok(m, "no se encontro pagos_transicion_valida en las migraciones");
    const db = new PGlite();
    try {
      await db.exec(m[0]);
      assert.equal(ESTADOS_ORDEN.length, 9);
      const distintos: string[] = [];
      for (const de of ESTADOS_ORDEN) {
        for (const a of ESTADOS_ORDEN) {
          const r = await db.query<{ v: boolean }>("SELECT public.pagos_transicion_valida($1, $2) AS v", [de, a]);
          if (r.rows[0].v !== transicionValida(de as EstadoOrden, a as EstadoOrden)) distintos.push(`${de}->${a}`);
        }
      }
      assert.deepEqual(distintos, []);
    } finally {
      await db.close();
    }
  });

  await prueba("cada RPC que llama Edge existe en las migraciones, con esos argumentos", () => {
    // La ultima definicion de cada una: sus argumentos, y cuales se pueden omitir.
    const firmas = new Map<string, Array<{ nombre: string; opcional: boolean }>>();
    for (const f of archivosPagos) {
      const sql = readFileSync(join(MIGRACIONES, f), "utf8");
      for (const [, funcion = "", args = ""] of sql.matchAll(/CREATE (?:OR REPLACE )?FUNCTION public\.(\w+)\(([\s\S]*?)\)\s*RETURNS/g)) {
        firmas.set(funcion, args.split(",").map((a) => a.trim()).filter(Boolean)
          .map((a) => ({ nombre: a.replace(/\s[\s\S]*/, ""), opcional: /\bDEFAULT\b/i.test(a) })));
      }
    }
    const carpetas = readdirSync(join(RAIZ, "supabase/functions")).filter((d) => d.startsWith("pagos-"));
    const archivos = [...carpetas, "_shared/pagos"].flatMap((d) => archivosDe(`supabase/functions/${d}`));
    const llamadas = archivos.flatMap((archivo) =>
      [...readFileSync(join(RAIZ, archivo), "utf8")
        .matchAll(/\.llamar(?:<[\s\S]*?>)?\(\s*"(\w+)"(?:,\s*\{([^}]*)\})?/g)]
        .map(([, funcion = "", args = ""]) => ({ archivo, funcion, args: args.match(/\bp_\w+\b/g) ?? [] })));
    for (const funcion of ["aplicar_evento_pago", "pagos_tomar_comparaciones", "pagos_anotar_comparacion", "pagos_anotar_sin_acceso"]) {
      assert.ok(llamadas.some((l) => l.funcion === funcion), `no se leyo la llamada a ${funcion}`);
    }
    const malas = llamadas.filter(({ funcion, args }) => {
      const firma = firmas.get(funcion);
      return !firma || args.some((a) => !firma.some((p) => p.nombre === a))
        || firma.some((p) => !p.opcional && !args.some((a) => a === p.nombre));
    });
    assert.deepEqual(malas, []);
  });

  await prueba("sin palabras prohibidas en pantallas ni avisos", () => {
    const prohibidas = ["garantia", "escrow", "deposito en garantia", "gratis", "comision 0", "pago protegido"];
    const archivos = [
      ...archivosDe("apps/web/components/pagos"),
      ...archivosDe("apps/web/app/(marketplace)/pagar"),
      ...archivosDe("apps/web/app/(marketplace)/vender/pagos"),
    ];
    assert.ok(archivos.length > 0, "no hay pantallas de pagos");
    const hallazgos: string[] = [];
    for (const f of archivos) {
      const t = sinAcentos(readFileSync(join(RAIZ, f), "utf8"));
      for (const p of prohibidas) if (t.includes(p)) hallazgos.push(`${f}: ${p}`);
    }
    for (const f of archivosPagos) {
      const sql = readFileSync(join(MIGRACIONES, f), "utf8");
      for (const m of sql.matchAll(/INSERT INTO public\.messages[\s\S]*?;/g)) {
        const t = sinAcentos(m[0]);
        for (const p of prohibidas) if (t.includes(p)) hallazgos.push(`${f} (aviso): ${p}`);
      }
    }
    assert.deepEqual(hallazgos, []);
  });

  console.log(`\n${fallas === 0 ? "PASS" : "FAIL"} contrato de pagos`);
  process.exit(fallas === 0 ? 0 : 1);
}

main();
