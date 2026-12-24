/**
 * Migracion "aviso al cerrar corto" (20261227000500) como migracion, encima de la de eventos al cerrar
 * (20261223190000), con las funciones REALES de comunidades cargadas en PGlite (scripts/lib/pglite-comunidades.ts):
 * - cambia archivar_comunidad y nada mas, y fuera del texto del aviso el cuerpo es el de antes;
 * - se puede aplicar otra vez, y sobre cualquier otra definicion se detiene sin cambiar nada;
 * - la reversion deja la funcion como estaba, sin tocar datos.
 * Que dice el aviso y a quien le llega: test-comunidades-al-eliminar-sql.ts.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-aviso-al-cerrar-corto-migracion-sql.ts
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, crearBaseConEventosAlCerrar, esperaError, extraerFuncion, MIGRACION_AVISO_AL_CERRAR_CORTO as MIGRACION,
  MIGRACION_EVENTOS_AL_CERRAR, nuevaComunidad, nuevoMiembro, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, bloque, conOtraLinea, definicion, enUnaLinea, foto, md5DelCuerpo, revertir, sinDejarHuella,
  sola } from "./lib/probar-migracion";

const REVERSION = "docs/rollback/20261227000500_comunidades_aviso_al_cerrar_corto_rollback.sql";
const FIRMA = "public.archivar_comunidad(uuid)";

let db: PGlite;
let antes: string[];
before(async () => {
  db = await crearBaseConEventosAlCerrar();
  antes = await foto(db);
});
after(async () => { await db?.close(); });

/** Cada prueba parte de la base sin la migracion y la deja igual. */
const conMigracion = (fn: () => Promise<void>) => sinDejarHuella(db, async () => {
  await db.exec(await readFile(MIGRACION, "utf8"));
  await fn();
});

test("cambia archivar_comunidad y ninguna otra, con los mismos permisos", async () => {
  await conMigracion(async () => {
    const despues = await foto(db);
    const [nueva, ...mas] = despues.filter((linea) => !antes.includes(linea));
    const [vieja, ...faltan] = antes.filter((linea) => !despues.includes(linea));
    assert.deepEqual([mas, faltan], [[], []]);
    assert.ok(nueva !== undefined && vieja !== undefined);
    const [firma, , , permisos] = nueva.split(" | ");
    assert.equal(firma, "archivar_comunidad(uuid)");
    assert.equal(permisos, vieja.split(" | ")[3]);
  });
  assert.deepEqual(await foto(db), antes);
});

test("fuera del texto del aviso, la funcion es la de antes", async () => {
  const leer = async (archivo: string): Promise<string> => {
    const def = extraerFuncion(await readFile(archivo, "utf8"), "public.archivar_comunidad");
    assert.ok(def !== null, `no encontre archivar_comunidad en ${archivo}`);
    return enUnaLinea(def);
  };
  const corto = "array_to_string((array_agg(c.cual ORDER BY c.inicia_at, c.id))[1:2], ', ') "
    + "|| CASE WHEN count(*) > 2 THEN ' y ' || (count(*) - 2) || ' más' ELSE '' END AS cuales";
  const nueva = await leer(MIGRACION);
  assert.ok(nueva.includes(corto));
  assert.equal(nueva.replace(corto, "string_agg(c.cual, ', ' ORDER BY c.inicia_at, c.id) AS cuales"),
    await leer(MIGRACION_EVENTOS_AL_CERRAR));
});

test("se puede aplicar otra vez, tambien si los cuerpos se guardaron con saltos \\r\\n", async () => {
  const sql = await readFile(MIGRACION, "utf8");
  const conSaltos = async () => db.exec((await definicion(db, FIRMA)).replace(/\r\n/g, "\n").replace(/\n/g, "\r\n"));
  await sinDejarHuella(db, async () => {
    await conSaltos();
    await db.exec(sql);
    const despues = await foto(db);
    await db.exec(sql);
    assert.deepEqual(await foto(db), despues);
    await conSaltos();
    await db.exec(sql);
    assert.deepEqual(await foto(db), despues);
  });
});

test("sobre otra definicion se detiene y no cambia nada", async () => {
  const sql = await readFile(MIGRACION, "utf8");
  const casos: ReadonlyArray<readonly [string, string, RegExp]> = [
    ["otro cuerpo", conOtraLinea(await definicion(db, FIRMA)), /^FRENO: archivar_comunidad no es la que se esperaba \(md5 [0-9a-f]{32}\)\./],
    ["sin la funcion", `drop function ${FIRMA}`, /^FRENO: archivar_comunidad no es la que se esperaba \(md5 ninguno\)\./],
    ["sin SECURITY DEFINER", `alter function ${FIRMA} security invoker`, /^FRENO: archivar_comunidad no es la que se esperaba \(md5 ninguno\)\./],
  ];
  for (const [cual, cambio, error] of casos) {
    await sinDejarHuella(db, async () => {
      await db.exec(cambio);
      await esperaError(db.exec(sql), error);
    });
    assert.deepEqual(await foto(db), antes, cual);
  }
});

test("comprueba sus permisos al terminar", async () => {
  const verifica = await bloque(MIGRACION, "verifica");
  await conMigracion(async () => { await db.exec(verifica); });
  for (const cambio of [
    `alter function ${FIRMA} security invoker`,
    `alter function ${FIRMA} reset search_path`,
    `grant execute on function ${FIRMA} to anon`,
    `grant execute on function ${FIRMA} to public`,
    `revoke execute on function ${FIRMA} from authenticated`,
  ]) {
    await conMigracion(async () => {
      await db.exec(cambio);
      await esperaError(db.exec(verifica), /^archivar_comunidad: permisos inesperados$/);
    });
  }
});

test("aplicar y revertir deja la funcion como estaba, sin tocar datos", async () => {
  const base = await crearBaseConEventosAlCerrar();
  try {
    await base.exec(`create schema if not exists supabase_migrations;
      create table if not exists supabase_migrations.schema_migrations (version text primary key);
      insert into supabase_migrations.schema_migrations values ('20261223190000'), ('20261227000500')`);
    const [fotoDeAntes, md5] = [await foto(base), await md5DelCuerpo(base, FIRMA)];
    await aplicar(base, MIGRACION);
    const fotoConMigracion = await foto(base);
    assert.notEqual(await md5DelCuerpo(base, FIRMA), md5);

    // Una comunidad eliminada con la migracion: tres eventos cancelados y un aviso corto.
    const [owner, ana] = [await nuevoPerfil(base), await nuevoPerfil(base)];
    const comunidad = await nuevaComunidad(base, owner);
    await nuevoMiembro(base, comunidad, ana);
    await base.query(
      `with nuevos as (insert into public.community_events (community_id, titulo, inicia_at, lugar_nombre)
         select $1, 'Taller ' || n, now() + make_interval(days => n), 'Parque del barrio' from generate_series(1, 3) n returning id)
       insert into public.community_event_rsvps (event_id, user_id) select id, $2 from nuevos`, [comunidad, ana]);
    await comoUsuario(base, owner, () => base.query("select public.archivar_comunidad($1)", [comunidad]));
    const datos = async () => [
      (await base.query("select * from public.community_events order by id")).rows,
      (await base.query("select * from public.communities order by id")).rows,
      (await base.query("select * from public.notifications order by id")).rows,
    ];
    const filas = await datos();
    assert.deepEqual(filas.map((f) => f.length), [3, 1, 1]);
    const { mensaje } = sola((await base.query<{ mensaje: string }>("select mensaje from public.notifications")).rows);
    assert.match(mensaje, / y 1 más\. La comunidad ya no existe\.$/);

    // Revertir se puede repetir, y despues se vuelve a aplicar igual.
    for (let vez = 0; vez < 2; vez++) {
      await revertir(base, REVERSION);
      assert.deepEqual(await foto(base), fotoDeAntes);
      assert.equal(await md5DelCuerpo(base, FIRMA), md5);
      assert.deepEqual(await datos(), filas);
    }
    const { rows } = await base.query<{ version: string }>("select version from supabase_migrations.schema_migrations");
    assert.deepEqual(rows.map(({ version }) => version), ["20261223190000"]);
    await aplicar(base, MIGRACION);
    assert.deepEqual(await foto(base), fotoConMigracion);
  } finally {
    await base.close();
  }
});

test("la reversion se detiene si la funcion no quedo como antes", async () => {
  const comprobacion = await bloque(REVERSION, "verify_rollback");
  await db.exec(comprobacion);
  await conMigracion(async () => {
    await esperaError(db.exec(comprobacion), /^VERIFY ROLLBACK: archivar_comunidad no quedó como antes$/);
  });
});
