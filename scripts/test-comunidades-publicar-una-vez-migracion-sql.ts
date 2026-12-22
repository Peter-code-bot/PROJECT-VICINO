/**
 * Migracion "publicar una sola vez" (20261223180000) como migracion, encima de la de al eliminar (20261222235000), con
 * las funciones REALES de comunidades cargadas en PGlite (scripts/lib/pglite-comunidades.ts):
 * - cambia publicar_en_comunidad y nada mas, y fuera de lo suyo el cuerpo es el de antes;
 * - DO $freno$: se aplica solo sobre la definicion que espera; sobre otra no cambia nada y dice por que;
 * - DO $verify$ nombra cada desvio;
 * - la reversion deja la funcion como estaba, sin tocar lo que ya se publico.
 * Que responde la funcion: test-comunidades-publicar-una-vez-sql.ts.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-publicar-una-vez-migracion-sql.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, crearBaseConAlEliminar, crearBaseConOrganizadores, esperaError, extraerFuncion,
  MIGRACION_PUBLICAR_UNA_VEZ as MIGRACION, nuevaComunidad, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, bloque, comentar, conOtraLinea, definicion, enUnaLinea, foto, md5DelCuerpo, revertir, sinComentarios,
  sinDejarHuella, sola } from "./lib/probar-migracion";

const REVERSION = "docs/rollback/20261223180000_comunidades_publicar_una_vez_rollback.sql";
const DE_ANTES = "supabase/migrations/20260916140000_comunidades_sin_limites_y_con_imagenes.sql";
const FIRMA_DE_ANTES = "public.publicar_en_comunidad(uuid, text, uuid, text[])";
const FIRMA = "public.publicar_en_comunidad(uuid, text, uuid, text[], uuid)";
/** El cuerpo de partida, el de produccion el 22-dic-2026. */
const MD5_DE_ANTES = "348cba74edce5c81e294b7ad113a184b";
const OTRA = "create function public.publicar_en_comunidad(p_otra text) returns text language sql as 'select p_otra'";

const esLaSuya = (linea: string): boolean => /^(public\.)?publicar_en_comunidad\(/.test(linea);

let db: PGlite;
before(async () => { db = await crearBaseConOrganizadores(); });
after(async () => { await db?.close(); });

// --- Que cambia ----------------------------------------------------------------------

test("cambia publicar_en_comunidad y ninguna otra, con los mismos permisos y una sola firma", async () => {
  const base = await crearBaseConAlEliminar();
  try {
    const permisos = (lineas: string[]) => sola(lineas.filter(esLaSuya)).split(" | ")[3];
    const antes = await foto(base);
    await aplicar(base, MIGRACION);
    const despues = await foto(base);
    assert.deepEqual(despues.filter((l) => !esLaSuya(l)), antes.filter((l) => !esLaSuya(l)));
    assert.equal(permisos(despues), permisos(antes));
  } finally {
    await base.close();
  }
  const { rows } = await db.query(
    `select pg_get_function_arguments(p.oid) as args, p.provolatile::text as volatilidad, p.prosecdef as definer,
            p.proconfig as config, pg_get_function_result(p.oid) as devuelve,
            has_function_privilege('public', p.oid, 'EXECUTE') as publico,
            has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
            has_function_privilege('authenticated', p.oid, 'EXECUTE') as autenticado
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'publicar_en_comunidad'`);
  assert.deepEqual(rows, [{
    args: "p_community_id uuid, p_texto text, p_parent_post_id uuid DEFAULT NULL::uuid, "
      + "p_imagenes text[] DEFAULT ARRAY[]::text[], p_clave uuid DEFAULT NULL::uuid",
    volatilidad: "v", definer: true, config: ["search_path=public"], devuelve: "jsonb",
    publico: false, anon: false, autenticado: true,
  }]);
});

test("fuera de lo suyo, la funcion es la de antes", async () => {
  const leer = async (archivo: string): Promise<string> => {
    const def = extraerFuncion(await readFile(archivo, "utf8"), "public.publicar_en_comunidad");
    assert.ok(def !== null, `no encontre publicar_en_comunidad en ${archivo}`);
    return enUnaLinea(def);
  };
  const SUYO = [
    ", p_clave uuid default null::uuid",
    " v_previa RECORD;",
    / IF p_clave IS NOT NULL THEN .*? RETURN jsonb_build_object\('id', v_id, 'created_at', v_previa\.created_at\); END IF; END IF;/,
  ];
  let nueva = await leer(MIGRACION);
  for (const suyo of SUYO) {
    const sinEso = nueva.replace(suyo, "");
    assert.notEqual(sinEso, nueva, String(suyo));
    nueva = sinEso;
  }
  nueva = nueva
    .replace("INSERT INTO community_posts (id, ", "INSERT INTO community_posts (")
    .replace("VALUES (COALESCE(v_id, gen_random_uuid()), ", "VALUES (");
  assert.equal(nueva, await leer(DE_ANTES));
});

// --- El freno --------------------------------------------------------------------------

test("el freno: sobre otra definicion la migracion no cambia nada y dice por que", async () => {
  const sql = await readFile(MIGRACION, "utf8");
  assert.equal(sinComentarios(sql.slice(0, sql.indexOf(await bloque(MIGRACION, "freno")))), "", "el freno va antes que todo");

  const base = await crearBaseConAlEliminar();
  try {
    assert.equal(await md5DelCuerpo(base, FIRMA_DE_ANTES), MD5_DE_ANTES);
    const original = await definicion(base, FIRMA_DE_ANTES);
    await base.exec(conOtraLinea(original));
    const vivo = await md5DelCuerpo(base, FIRMA_DE_ANTES);
    const antes = await foto(base);
    await esperaError(aplicar(base, MIGRACION),
      new RegExp(`^FRENO: el cuerpo vivo de public\\.publicar_en_comunidad es otro \\(md5 ${vivo} y se esperaba ${MD5_DE_ANTES}\\)`));
    assert.deepEqual(await foto(base), antes);
    await base.exec(original);

    const casos: readonly [string, RegExp][] = [
      [`drop function ${FIRMA_DE_ANTES}`, /^FRENO: .* tiene 0 definiciones/],
      [OTRA, /^FRENO: .* tiene 2 definiciones/],
      [`drop function ${FIRMA_DE_ANTES}; ${OTRA}`, /^FRENO: .* tiene otra firma/],
      [`alter function ${FIRMA_DE_ANTES} security invoker`, /^FRENO: .* no es SECURITY DEFINER/],
    ];
    for (const [cambio, error] of casos) {
      await sinDejarHuella(base, async () => {
        await base.exec(cambio);
        await esperaError(base.exec(sql), error);
      });
    }

    // El mismo cuerpo guardado con saltos \r\n es el que espera: se aplica.
    await base.exec(original.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n"));
    await aplicar(base, MIGRACION);
  } finally {
    await base.close();
  }
});

test("el freno: aplicada otra vez, se detiene y no cambia nada", async () => {
  const antes = await foto(db);
  await esperaError(aplicar(db, MIGRACION), /^FRENO: .* tiene otra firma\. .* ya esta aplicada/);
  assert.deepEqual(await foto(db), antes);
});

// --- El verify --------------------------------------------------------------------------

test("el verify nombra cada desvio", async () => {
  const verify = await bloque(MIGRACION, "verify");
  const obligatoria = (await definicion(db, FIRMA)).replace("p_clave uuid DEFAULT NULL::uuid", "p_clave uuid");
  const desvios: readonly [string, RegExp][] = [
    [`drop function ${FIRMA}`, /^VERIFY: .* tiene 0 definiciones/],
    [OTRA, /^VERIFY: .* tiene 2 definiciones/],
    [`drop function ${FIRMA}; ${OTRA}`, /^VERIFY: .* no tiene los cinco parametros/],
    [`drop function ${FIRMA}; ${obligatoria
      .replace("p_parent_post_id uuid DEFAULT NULL::uuid", "p_parent_post_id uuid")
      .replace("p_imagenes text[] DEFAULT ARRAY[]::text[]", "p_imagenes text[]")}`, /^VERIFY: .* tiene 0 parametros opcionales/],
    [`alter function ${FIRMA} security invoker`, /^VERIFY: .* no es SECURITY DEFINER/],
    [`alter function ${FIRMA} reset search_path`, /^VERIFY: .* no tiene search_path=public/],
    [`grant execute on function ${FIRMA} to public`, /^VERIFY: PUBLIC ejecuta/],
    [`grant execute on function ${FIRMA} to anon`, /^VERIFY: anon ejecuta/],
    [`revoke execute on function ${FIRMA} from authenticated`, /^VERIFY: authenticated no ejecuta/],
  ];
  await db.exec(verify);
  for (const [cambio, error] of desvios) {
    await sinDejarHuella(db, async () => {
      await db.exec(cambio);
      await esperaError(db.exec(verify), error);
    });
  }
  await db.exec(verify);
});

// --- La reversion ------------------------------------------------------------------------

test("aplicar y revertir deja la funcion como estaba, sin tocar lo publicado", async () => {
  const base = await crearBaseConAlEliminar();
  try {
    await comentar(base, FIRMA_DE_ANTES, DE_ANTES);
    const antes = await foto(base);
    await aplicar(base, MIGRACION);
    const conMigracion = await foto(base);

    const ana = await nuevoPerfil(base);
    const comunidad = await nuevaComunidad(base, ana);
    const publicar = (args: string, valores: unknown[]) =>
      comoUsuario(base, ana, () => base.query(`select public.publicar_en_comunidad(${args})`, valores));
    await publicar("p_community_id => $1, p_texto => $2, p_clave => $3", [comunidad, "Con clave", randomUUID()]);
    const filas = async () => (await base.query("select * from public.community_posts order by created_at, id")).rows;
    const publicado = await filas();

    await revertir(base, REVERSION);
    assert.deepEqual(await foto(base), antes);
    assert.equal(await md5DelCuerpo(base, FIRMA_DE_ANTES), MD5_DE_ANTES);
    assert.deepEqual(await filas(), publicado);
    await publicar("p_community_id => $1, p_texto => $2", [comunidad, "Sin clave"]);
    assert.equal((await filas()).length, 2);

    // Revertir otra vez no cambia nada, y la migracion se vuelve a aplicar igual.
    await revertir(base, REVERSION);
    assert.deepEqual(await foto(base), antes);
    await aplicar(base, MIGRACION);
    assert.deepEqual(await foto(base), conMigracion);
  } finally {
    await base.close();
  }
});

test("la reversion se detiene si la funcion no quedo como antes", async () => {
  const comprobacion = await bloque(REVERSION, "verify_rollback");
  const base = await crearBaseConAlEliminar();
  try {
    await base.exec(comprobacion);
    for (const cambio of [conOtraLinea(await definicion(base, FIRMA_DE_ANTES)), `drop function ${FIRMA_DE_ANTES}`, OTRA]) {
      await sinDejarHuella(base, async () => {
        await base.exec(cambio);
        await esperaError(base.exec(comprobacion), /^VERIFY ROLLBACK: public\.publicar_en_comunidad no es la de antes/);
      });
    }
  } finally {
    await base.close();
  }
});
