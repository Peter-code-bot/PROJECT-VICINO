/**
 * Migracion "eventos al cerrar" (20261223190000) como migracion, encima de la de al eliminar (20261222235000), con las
 * funciones REALES de comunidades cargadas en PGlite (scripts/lib/pglite-comunidades.ts):
 * - cambia tres funciones y nada mas, y fuera de lo suyo el cuerpo es el de antes;
 * - DO $freno$: se aplica solo sobre las definiciones que espera; sobre otras no cambia nada y dice cual es;
 * - DO $verify$ nombra cada desvio;
 * - la reversion deja las funciones como estaban, sin tocar datos.
 * Que responde cada funcion: test-comunidades-eventos-sql.ts (crear), test-comunidades-eventos-editar-sql.ts (editar) y
 * test-comunidades-al-eliminar-sql.ts (archivar).
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-eventos-al-cerrar-migracion-sql.ts
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, crearBaseConAlEliminar, crearBaseConOrganizadores, esperaError, extraerFuncion,
  MIGRACION_AL_ELIMINAR, MIGRACION_EVENTOS_AL_CERRAR as MIGRACION, MIGRACION_ORGANIZADORES, nuevaComunidad, nuevoMiembro,
  nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, bloque, comentar, conOtraLinea, definicion, enUnaLinea, escapar, foto, md5DelCuerpo, revertir,
  sinComentarios, sinDejarHuella, sola } from "./lib/probar-migracion";

const REVERSION = "docs/rollback/20261223190000_comunidades_eventos_al_cerrar_rollback.sql";

interface Funcion {
  nombre: string; firma: string; config: string;
  /** El md5 del cuerpo de partida (el de produccion el 22-dic-2026) y la migracion que lo definio. */
  md5: string; fuente: string;
  /** Lo suyo, en una linea: el trozo nuevo y lo que habia en su lugar. */
  cambios: readonly (readonly [string | RegExp, string])[];
}

const DATOS = "uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer";
const SIGUE_VIVA = "SELECT c.nombre INTO v_nombre FROM public.communities c WHERE c.id = p_community_id AND c.is_hidden = FALSE "
  + "AND c.archived_at IS NULL; IF NOT FOUND THEN RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002'; END IF; ";
const TOMA_LA_LLAVE = "PERFORM pg_advisory_xact_lock( hashtextextended('comunidad:eventos:' || p_community_id::text, 0)); ";

const FUNCIONES: readonly Funcion[] = [
  { nombre: "crear_evento_comunidad", firma: `public.crear_evento_comunidad(${DATOS})`, config: "search_path=public",
    md5: "dfd4da775971949df0b6e1142fe9a132", fuente: MIGRACION_ORGANIZADORES,
    // La misma lectura de arriba, otra vez y despues de la llave.
    cambios: [[TOMA_LA_LLAVE + SIGUE_VIVA, TOMA_LA_LLAVE]] },
  { nombre: "editar_evento_comunidad", firma: `public.editar_evento_comunidad(${DATOS})`, config: 'search_path=""',
    md5: "b039caec92c3c8830d67a32848e64f55", fuente: MIGRACION_ORGANIZADORES,
    cambios: [
      ["IF NOT FOUND OR v_evento.oculto_por_moderacion THEN", "IF NOT FOUND THEN"],
      ["IF (p_inicia_at IS DISTINCT FROM", "IF NOT v_evento.oculto_por_moderacion AND (p_inicia_at IS DISTINCT FROM"],
      [/IF v_post IS NULL THEN (INSERT INTO public\.community_posts .*? RETURNING id INTO v_post;)/,
        "IF v_post IS NULL THEN IF NOT v_evento.oculto_por_moderacion THEN $1 END IF;"],
    ] },
  { nombre: "archivar_comunidad", firma: "public.archivar_comunidad(uuid)", config: "search_path=public",
    md5: "460de2a042339552f3241449beeda3a5", fuente: MIGRACION_AL_ELIMINAR,
    cambios: [
      ["v_aviso RECORD;", "v_evento RECORD;"],
      [/FOR v_aviso IN .*? END LOOP;/, "<EL AVISO>"],
    ] },
];
const otraFirma = (nombre: string): string =>
  `create function public.${nombre}(p_otra text) returns text language sql as 'select p_otra'`;
const esSuya = (linea: string): boolean => FUNCIONES.some(({ nombre }) => new RegExp(`^(public\\.)?${nombre}\\(`).test(linea));

let db: PGlite;
before(async () => { db = await crearBaseConOrganizadores(); });
after(async () => { await db?.close(); });

// --- Que cambia ----------------------------------------------------------------------

test("cambia esas tres funciones y ninguna otra, con la misma firma y los mismos permisos", async () => {
  const base = await crearBaseConAlEliminar();
  try {
    const como = async () => (await base.query(
      `select p.oid::regprocedure::text as firma, pg_get_function_arguments(p.oid) as args, p.provolatile::text as volatilidad,
              pg_get_function_result(p.oid) as devuelve, p.prosecdef as definer, p.proconfig as config, p.proacl::text as permisos
         from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any($1::text[]) order by 1`,
      [FUNCIONES.map((f) => f.nombre)])).rows;
    const [antes, firmasDeAntes] = [await foto(base), await como()];
    await aplicar(base, MIGRACION);
    const despues = await foto(base);
    assert.deepEqual(despues.filter((l) => !esSuya(l)), antes.filter((l) => !esSuya(l)));
    assert.equal(despues.filter((l) => !antes.includes(l)).length, FUNCIONES.length);
    assert.equal(firmasDeAntes.length, FUNCIONES.length);
    assert.deepEqual(await como(), firmasDeAntes);
  } finally {
    await base.close();
  }
});

test("fuera de lo suyo, las tres son las de antes", async () => {
  const leer = async (archivo: string, nombre: string): Promise<string> => {
    const def = extraerFuncion(await readFile(archivo, "utf8"), `public.${nombre}`);
    assert.ok(def !== null, `no encontre ${nombre} en ${archivo}`);
    return enUnaLinea(def);
  };
  for (const { nombre, fuente, cambios } of FUNCIONES) {
    let nueva = await leer(MIGRACION, nombre);
    for (const [suyo, deAntes] of cambios) {
      const sinEso = nueva.replace(suyo, deAntes);
      assert.notEqual(sinEso, nueva, `${nombre}: ${suyo}`);
      nueva = sinEso;
    }
    const vieja = (await leer(fuente, nombre)).replace(/FOR v_evento IN .*? END LOOP;/, "<EL AVISO>");
    assert.equal(nueva, vieja, nombre);
  }
});

// --- El freno --------------------------------------------------------------------------

test("el freno: sobre otra definicion la migracion no cambia nada y dice cual es", async () => {
  const sql = await readFile(MIGRACION, "utf8");
  assert.equal(sinComentarios(sql.slice(0, sql.indexOf(await bloque(MIGRACION, "freno")))), "", "el freno va antes que todo");

  const base = await crearBaseConAlEliminar();
  try {
    for (const { nombre, firma, md5 } of FUNCIONES) {
      assert.equal(await md5DelCuerpo(base, firma), md5, `el cuerpo de partida de ${nombre}`);
      const original = await definicion(base, firma);
      await base.exec(conOtraLinea(original));
      const vivo = await md5DelCuerpo(base, firma);
      const antes = await foto(base);
      await esperaError(aplicar(base, MIGRACION),
        new RegExp(`^FRENO: el cuerpo vivo de ${escapar(firma)} es otro \\(md5 ${vivo} y se esperaba ${md5}\\)`));
      assert.deepEqual(await foto(base), antes, nombre);
      await base.exec(original);

      const casos: readonly [string, RegExp][] = [
        [`drop function ${firma}`, new RegExp(`^FRENO: public\\.${nombre} tiene 0 definiciones`)],
        [otraFirma(nombre), new RegExp(`^FRENO: public\\.${nombre} tiene 2 definiciones`)],
        [`drop function ${firma}; ${otraFirma(nombre)}`, new RegExp(`^FRENO: falta ${escapar(firma)}`)],
        [`alter function ${firma} security invoker`, new RegExp(`^FRENO: ${escapar(firma)} no es SECURITY DEFINER`)],
      ];
      for (const [cambio, error] of casos) {
        await sinDejarHuella(base, async () => {
          await base.exec(cambio);
          await esperaError(base.exec(sql), error);
        });
      }
    }
    // Los mismos cuerpos guardados con saltos \r\n son los que espera: se aplica.
    for (const { firma } of FUNCIONES) {
      await base.exec((await definicion(base, firma)).replace(/\r\n/g, "\n").replace(/\n/g, "\r\n"));
    }
    await aplicar(base, MIGRACION);
  } finally {
    await base.close();
  }
});

test("el freno: aplicada otra vez, se detiene y no cambia nada", async () => {
  const antes = await foto(db);
  await esperaError(aplicar(db, MIGRACION), /^FRENO: el cuerpo vivo de public\..* es otro .* ya esta aplicada/);
  assert.deepEqual(await foto(db), antes);
});

// --- El verify --------------------------------------------------------------------------

test("el verify nombra cada desvio", async () => {
  const verify = await bloque(MIGRACION, "verify");
  await db.exec(verify);
  for (const { nombre, firma, config } of FUNCIONES) {
    const f = escapar(firma);
    const desvios: readonly [string, RegExp][] = [
      [`drop function ${firma}`, new RegExp(`^VERIFY: public\\.${nombre} tiene 0 definiciones`)],
      [otraFirma(nombre), new RegExp(`^VERIFY: public\\.${nombre} tiene 2 definiciones`)],
      [`drop function ${firma}; ${otraFirma(nombre)}`, new RegExp(`^VERIFY: falta ${f}`)],
      [`alter function ${firma} security invoker`, new RegExp(`^VERIFY: ${f} no es SECURITY DEFINER`)],
      [`alter function ${firma} reset search_path`, new RegExp(`^VERIFY: ${f} no tiene ${escapar(config)}`)],
      [`grant execute on function ${firma} to public`, new RegExp(`^VERIFY: PUBLIC ejecuta ${f}`)],
      [`grant execute on function ${firma} to anon`, new RegExp(`^VERIFY: anon ejecuta ${f}`)],
      [`revoke execute on function ${firma} from authenticated`, new RegExp(`^VERIFY: authenticated no ejecuta ${f}`)],
    ];
    for (const [cambio, error] of desvios) {
      await sinDejarHuella(db, async () => {
        await db.exec(cambio);
        await esperaError(db.exec(verify), error);
      });
    }
  }
  await db.exec(verify);
});

// --- La reversion ------------------------------------------------------------------------

test("aplicar y revertir deja las funciones como estaban, sin tocar datos", async () => {
  const base = await crearBaseConAlEliminar();
  try {
    for (const { firma, fuente } of FUNCIONES) await comentar(base, firma, fuente);
    const antes = await foto(base);
    await aplicar(base, MIGRACION);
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
    const datos = async () => [
      (await base.query("select * from public.community_events order by id")).rows,
      (await base.query("select * from public.community_event_rsvps order by event_id, user_id")).rows,
      (await base.query("select * from public.communities order by id")).rows,
      (await base.query("select * from public.notifications order by id")).rows,
    ];
    const filas = await datos();
    assert.deepEqual(filas.map((f) => f.length), [1, 1, 1, 1]);

    await revertir(base, REVERSION);
    assert.deepEqual(await foto(base), antes);
    for (const { firma, md5 } of FUNCIONES) assert.equal(await md5DelCuerpo(base, firma), md5, firma);
    assert.deepEqual(await datos(), filas);

    // Revertir otra vez no cambia nada, y la migracion se vuelve a aplicar igual.
    await revertir(base, REVERSION);
    assert.deepEqual(await foto(base), antes);
    await aplicar(base, MIGRACION);
    assert.deepEqual(await foto(base), conMigracion);
  } finally {
    await base.close();
  }
});

test("la reversion se detiene y nombra la funcion que no quedo como antes", async () => {
  const comprobacion = await bloque(REVERSION, "verify_rollback");
  const base = await crearBaseConAlEliminar();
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
