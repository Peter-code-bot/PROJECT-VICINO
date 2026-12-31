// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261223160000_bitacora_comunidades_y_whatsapp: verificar una comunidad y conectar,
// pausar, reactivar o quitar un numero de WhatsApp quedan en audit_log, en la misma transaccion
// que el cambio, y lo demas de esas funciones sigue igual. Con las de hoy: la de quitar un numero la volvio a escribir
// 20261231001100_borrar_en_las_redes.
//
// Las tablas, reglas y funciones salen de las migraciones (lib/pglite-moderacion.ts). Cada
// prueba corre en una transaccion que se deshace.
//
//   pnpm exec tsx --test scripts/test-comunidades-y-whatsapp-bitacora-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { funcionDe, sinCargar } from "./lib/migraciones.mjs";
import { comoUsuario, darRol, extraerFuncion, nuevaComunidad, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, bitacora, crearBaseModeracion, deshaciendo, estado, leerDelRepo, rechaza, revertir } from "./lib/pglite-moderacion";

const NOMBRE = "20261223160000_bitacora_comunidades_y_whatsapp";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const BANDEJA = "supabase/migrations/20261217100000_bandeja_whatsapp.sql";
const DEL_VENDEDOR = "supabase/migrations/20261228000000_redes_del_vendedor.sql";
const BORRAR = "20261231001100_borrar_en_las_redes";
const FUNCIONES = [
  "public.cambiar_estado_canal_whatsapp(uuid,boolean)",
  "public.conectar_canal_whatsapp(uuid,text,text,text)",
  "public.eliminar_canal_whatsapp(uuid)",
  "public.verificar_comunidad_organizador(uuid,boolean)",
];

/** La base de hoy mas los numeros de WhatsApp, tal como los dejo su migracion. */
async function crearBase(): Promise<PGlite> {
  const sql = await leerDelRepo(BANDEJA);
  const tabla = /CREATE TABLE IF NOT EXISTS public\.canales_whatsapp \([\s\S]*?\n\);/.exec(sql)?.[0];
  assert.ok(tabla, "la migracion de la bandeja ya no crea canales_whatsapp");
  const funciones = ["conectar_canal_whatsapp", "cambiar_estado_canal_whatsapp", "eliminar_canal_whatsapp"].map((nombre) => {
    const cuerpo = extraerFuncion(sql, `public.${nombre}`);
    assert.ok(cuerpo, `la migracion de la bandeja ya no define ${nombre}`);
    const permisos = sql.match(new RegExp(`^(REVOKE|GRANT)[^;]*public\\.${nombre}\\([^;]*;`, "gm")) ?? [];
    assert.ok(permisos.length >= 2, `la migracion de la bandeja ya no da permisos a ${nombre}`);
    return [cuerpo, ...permisos].join("\n");
  });
  const base = await crearBaseModeracion();
  await base.exec([tabla, ...funciones].join("\n"));
  return base;
}

/** Quitar un numero, como hoy. De la que volvio a escribir esa funcion, y de las que necesita, solo lo que ella usa. */
async function ponerLaDeHoy(base: PGlite): Promise<void> {
  const avisos = /CREATE TABLE IF NOT EXISTS public\.eventos_webhook_whatsapp \([\s\S]*?\n\);/.exec(await leerDelRepo(BANDEJA))?.[0];
  const columnas = /ALTER TABLE public\.canales_whatsapp\n[^;]*;/.exec(await leerDelRepo(DEL_VENDEDOR))?.[0];
  assert.ok(avisos && columnas, "ya no estan los avisos guardados, o las columnas de quien conecto un numero");
  await base.exec([
    avisos, columnas, "create schema redes_privadas;",
    funcionDe("20261227000800_whatsapp_telefono_y_ediciones", "public.whatsapp_aviso_recortado"),
    funcionDe(BORRAR, "redes_privadas.vaciar_avisos"),
    funcionDe(BORRAR, "public.eliminar_canal_whatsapp"),
  ].join("\n"));
}

let db: PGlite;
let admin: string;
let dueno: string;
before(async () => {
  db = await crearBase();
  await aplicar(db, MIGRACION);
  await ponerLaDeHoy(db);
  [admin, dueno] = [await nuevoPerfil(db), await nuevoPerfil(db)];
  await darRol(db, admin, "admin");
});
after(async () => { await db?.close(); });

// --- Ayudantes ------------------------------------------------------------------------

/** Llama a una de las cuatro como esa persona y devuelve lo que contesta. */
async function llamar<T>(quien: string, funcion: string, ...datos: unknown[]): Promise<T> {
  const { rows } = await comoUsuario(db, quien, () =>
    db.query<{ r: T }>(`select public.${funcion}(${datos.map((_, i) => `$${i + 1}`).join(", ")}) as r`, datos));
  assert.ok(rows[0]);
  return rows[0].r;
}
const verificar = (comunidad: string, si: boolean, quien = admin) =>
  llamar<{ verificada: boolean }>(quien, "verificar_comunidad_organizador", comunidad, si);
const vendedor = async () => {
  const id = await nuevoPerfil(db);
  await db.query("update public.profiles set es_vendedor = true where id = $1", [id]);
  return id;
};
const conectar = (negocio: string, telefono = "123456789012345") =>
  llamar<string>(admin, "conectar_canal_whatsapp", negocio, telefono, "987654321098765", "+52 222 123 4567");
/** Lo anotado, en orden y sin fecha. */
const anotado = async () => (await bitacora(db)).map((f) => [f.actor_id, f.action, f.target_type, f.target_id, f.metadata]);
const prueba = (nombre: string, fn: () => Promise<void>) => test(nombre, () => deshaciendo(db, fn));

// --- Comunidades ----------------------------------------------------------------------

prueba("verificar una comunidad anota quien, cual y a quien", async () => {
  const comunidad = await nuevaComunidad(db, dueno);
  assert.deepEqual(await verificar(comunidad, true), { verificada: true });
  assert.deepEqual(await anotado(), [[admin, "verify_community", "community", comunidad, { userId: dueno }]]);
});

prueba("quitar la verificacion anota a quien la tenia, aunque la comunidad ya sea de otra persona", async () => {
  const [comunidad, nuevo] = [await nuevaComunidad(db, dueno), await nuevoPerfil(db)];
  await verificar(comunidad, true);
  await db.query("update public.communities set owner_id = $2 where id = $1", [comunidad, nuevo]);
  assert.deepEqual(await verificar(comunidad, false), { verificada: false });
  assert.deepEqual(await anotado(), [
    [admin, "unverify_community", "community", comunidad, { userId: dueno }],
    [admin, "verify_community", "community", comunidad, { userId: dueno }],
  ]);
});

prueba("quitarla cuando ya no hay a quien se anota sin persona", async () => {
  const comunidad = await nuevaComunidad(db, dueno);
  await db.query("update public.communities set organizador_verificado_at = now() where id = $1", [comunidad]);
  assert.deepEqual(await verificar(comunidad, false), { verificada: false });
  assert.deepEqual(await anotado(), [[admin, "unverify_community", "community", comunidad, { userId: null }]]);
});

// --- WhatsApp -------------------------------------------------------------------------

prueba("conectar un numero anota el canal y el negocio, nunca el numero", async () => {
  const negocio = await vendedor();
  const canal = await conectar(negocio);
  assert.deepEqual(await anotado(), [[admin, "connect_whatsapp_channel", "whatsapp_channel", canal, { userId: negocio }]]);
  assert.doesNotMatch(JSON.stringify(await anotado()), /123456789012345|987654321098765|222 123 4567/);
});

prueba("volver a conectar el mismo numero conserva el canal y se anota otra vez", async () => {
  const negocio = await vendedor();
  const canal = await conectar(negocio);
  assert.equal(await conectar(negocio), canal);
  assert.deepEqual((await anotado()).map((f) => [f[1], f[3]]), [["connect_whatsapp_channel", canal], ["connect_whatsapp_channel", canal]]);
});

prueba("pausar, reactivar y quitar un numero se anotan, cada uno con su nombre", async () => {
  const negocio = await vendedor();
  const canal = await conectar(negocio);
  assert.equal(await llamar(admin, "cambiar_estado_canal_whatsapp", canal, false), true);
  assert.deepEqual((await anotado()).map((f) => f[1]), ["connect_whatsapp_channel", "pause_whatsapp_channel"]);
  assert.equal(await llamar(admin, "cambiar_estado_canal_whatsapp", canal, true), true);
  assert.equal(await llamar(admin, "eliminar_canal_whatsapp", canal), true);
  assert.deepEqual(await anotado(), ["connect", "disconnect", "pause", "resume"].map((accion) =>
    [admin, `${accion}_whatsapp_channel`, "whatsapp_channel", canal, { userId: negocio }]));
  assert.equal((await db.query("select 1 from public.canales_whatsapp")).rows.length, 0);
});

prueba("un canal que no existe contesta que no, y no anota nada", async () => {
  assert.equal(await llamar(admin, "cambiar_estado_canal_whatsapp", randomUUID(), true), false);
  assert.equal(await llamar(admin, "eliminar_canal_whatsapp", randomUUID()), false);
  assert.deepEqual(await anotado(), []);
});

// --- Lo que se rechaza ----------------------------------------------------------------

prueba("lo que se rechaza no cambia nada ni se anota", async () => {
  const [comunidad, sinDueno, negocio, moderador] = [
    await nuevaComunidad(db, dueno), await nuevaComunidad(db, dueno), await vendedor(), await nuevoPerfil(db)];
  await darRol(db, moderador, "moderator");
  await db.query("update public.communities set owner_id = null where id = $1", [sinDueno]);
  const canal = await conectar(negocio);
  const antes = await anotado();
  const intento = (quien: string, sql: string, datos: unknown[], codigo: string, mensaje: RegExp) =>
    comoUsuario(db, quien, () => rechaza(db, sql, datos, codigo, mensaje));

  for (const quien of [dueno, moderador]) {
    await intento(quien, "select public.verificar_comunidad_organizador($1, true)", [comunidad], "42501", /Solo un admin/);
    await intento(quien, "select public.conectar_canal_whatsapp($1, '55500011122', '987654321098765')", [negocio], "42501", /Solo un administrador/);
    await intento(quien, "select public.cambiar_estado_canal_whatsapp($1, false)", [canal], "42501", /Solo un administrador/);
    await intento(quien, "select public.eliminar_canal_whatsapp($1)", [canal], "42501", /Solo un administrador/);
  }
  await intento(admin, "select public.verificar_comunidad_organizador($1, true)", [sinDueno], "22023", /no tiene dueno/);
  await intento(admin, "select public.verificar_comunidad_organizador($1, true)", [randomUUID()], "P0002", /no esta disponible/);
  await intento(admin, "select public.conectar_canal_whatsapp($1, '55500011122', '987654321098765')", [negocio], "23505", /ya tiene otro/);

  assert.deepEqual(await anotado(), antes);
  const { rows } = await db.query<{ estado: string }>("select estado from public.canales_whatsapp where id = $1", [canal]);
  assert.deepEqual(rows, [{ estado: "activo" }]);
});

// --- Aplicar, repetir y revertir ------------------------------------------------------

test("las cuatro funciones que se prueban son las de hoy", () => {
  // Si otra migracion vuelve a escribir una, va tambien en la base de este guion: sin ella se prueba la de antes.
  const cargadas = ["20261214120000_comunidades_organizadores", "20261217100000_bandeja_whatsapp", NOMBRE, BORRAR];
  assert.deepEqual(sinCargar(cargadas, (funcion) => FUNCIONES.some((firma) => firma.startsWith(`${funcion}(`))), []);
});

test("solo cambian esas cuatro funciones; se puede repetir y revertir", async () => {
  const base = await crearBase();
  try {
    const antes = await estado(base);
    await aplicar(base, MIGRACION);
    const despues = await estado(base);
    const cambiadas = despues.funciones.filter((f) => {
      const previa = antes.funciones.find((a) => a.firma === f.firma);
      return !previa || previa.cuerpo !== f.cuerpo;
    });
    assert.deepEqual(cambiadas.map((f) => f.firma), FUNCIONES);
    assert.deepEqual(
      despues.funciones.map(({ firma, permisos, forma }) => ({ firma, permisos, forma })),
      antes.funciones.map(({ firma, permisos, forma }) => ({ firma, permisos, forma })), "permisos y forma no cambian");
    assert.deepEqual(despues.permisos, antes.permisos);
    await aplicar(base, MIGRACION);
    assert.deepEqual(await estado(base), despues, "repetirla no cambia nada");

    await revertir(base, REVERSION);
    assert.deepEqual(await estado(base), antes, "la reversion las deja como estaban");
    await revertir(base, REVERSION);
    assert.deepEqual(await estado(base), antes, "la reversion se puede repetir");
  } finally {
    await base.close();
  }
});

test("se detiene si alguna de las cuatro no es la conocida, y no cambia ninguna", async () => {
  const base = await crearBase();
  try {
    await base.exec(`create or replace function public.eliminar_canal_whatsapp(p_canal_id uuid) returns boolean
      language plpgsql security definer set search_path = '' as $$ begin return false; end; $$;`);
    const antes = await estado(base);
    await assert.rejects(aplicar(base, MIGRACION), /eliminar_canal_whatsapp.*no es la conocida/);
    assert.deepEqual(await estado(base), antes);
  } finally {
    await base.close();
  }
});
