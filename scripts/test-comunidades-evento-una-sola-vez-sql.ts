/**
 * Un evento no se crea dos veces (20261231007300): si se pierde la respuesta y se vuelve a tocar «Crear evento», la base contesta el que
 * ya estaba, sin otro hilo ni otro aviso. Con las funciones REALES de comunidades en PGlite (scripts/lib/pglite-comunidades.ts).
 *
 * PGlite es una sola conexion: que dos toques a la vez se formen uno detras de otro lo da la llave comunidad:eventos:<comunidad>, que la
 * funcion ya tomaba; aqui se comprueba que se mire despues de tomarla.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-evento-una-sola-vez-sql.ts
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, crearBaseConOrganizadores, nuevaComunidad, nuevoMiembro, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, definicion, foto, revertir, sinDejarHuella, sola } from "./lib/probar-migracion";

const NOMBRE = "20261231007300_comunidades_evento_una_sola_vez";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const CREAR = "public.crear_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, double precision, "
  + "double precision, text, integer)";
const EN_DIAS = (dias: number) => new Date(Date.now() + dias * 86_400_000).toISOString();

interface Creado { event_id: string; post_id: string }
interface Evento {
  titulo: string; inicia: string; lugar: string; descripcion: string; termina: string | null;
  direccion: string | null; lat: number | null; lng: number | null; foto: string | null; cupo: number | null;
}

let db: PGlite;
let antes: string[];
let despues: string[];
before(async () => {
  db = await crearBaseConOrganizadores();
  await db.exec("create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key)");
  antes = await foto(db);
  await aplicar(db, MIGRACION);
  despues = await foto(db);
});
after(async () => { await db?.close(); });

/** Una comunidad con quien la fundo, otra persona al mando y un miembro. */
async function cuadra() {
  const [duena, modera, vecino] = [await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];
  const comunidad = await nuevaComunidad(db, duena);
  await nuevoMiembro(db, comunidad, modera, "moderator");
  await nuevoMiembro(db, comunidad, vecino);
  const posada: Evento = { titulo: "Posada de la cuadra", inicia: EN_DIAS(3), lugar: "Parque del barrio", descripcion: "Traigan cobija",
    termina: EN_DIAS(4), direccion: "Calle 5 de Mayo 10", lat: 19.0437, lng: -98.1987, foto: `${comunidad}/${duena}/uno.webp`, cupo: 20 };
  const crear = async (quien: string, cambio: Partial<Evento> = {}) => {
    const e = { ...posada, ...cambio };
    const { rows } = await comoUsuario(db, quien, () => db.query<{ r: Creado }>(
      "select public.crear_evento_comunidad($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) as r",
      [comunidad, e.titulo, e.inicia, e.lugar, e.descripcion, e.termina, e.direccion, e.lat, e.lng, e.foto, e.cupo]));
    return sola(rows).r;
  };
  const escrito = async () => sola((await db.query<{ eventos: number; hilos: number; avisos: number }>(
    `select (select count(*)::int from public.community_events where community_id = $1::uuid) as eventos,
            (select count(*)::int from public.community_posts where community_id = $1::uuid) as hilos,
            (select count(*)::int from public.notifications where data->>'community_id' = $1::uuid::text) as avisos`, [comunidad])).rows);
  const marcar = (cambio: string) => db.query(`update public.community_events set ${cambio} where community_id = $1`, [comunidad]);
  return { comunidad, duena, modera, crear, escrito, marcar };
}

test("volver a tocar contesta el mismo evento, sin otro hilo ni otro aviso, y no gasta el tope del dia", async () => {
  const { comunidad, duena, crear, escrito } = await cuadra();
  const primero = await crear(duena);
  for (let vez = 0; vez < 6; vez++) assert.deepEqual(await crear(duena), primero);
  // Los espacios se recortan antes de comparar, y la foto se vuelve a subir con otro nombre.
  assert.deepEqual(await crear(duena, { titulo: "  Posada de la cuadra ", direccion: " Calle 5 de Mayo 10 ", foto: `${comunidad}/${duena}/dos.webp` }), primero);
  assert.deepEqual(await escrito(), { eventos: 1, hilos: 1, avisos: 2 });
  // Con el tope del dia lleno, repetir sigue contestando.
  for (let n = 1; n < 5; n++) await crear(duena, { titulo: `Posada ${n}` });
  await assert.rejects(crear(duena, { titulo: "Otra posada" }), /ya creo 5 eventos hoy/);
  assert.deepEqual(await crear(duena), primero);
});

test("tambien sin los datos opcionales", async () => {
  const { duena, crear, escrito } = await cuadra();
  const sinNada = { descripcion: "", termina: null, direccion: null, lat: null, lng: null, foto: null, cupo: null };
  const primero = await crear(duena, sinNada);
  assert.deepEqual(await crear(duena, sinNada), primero);
  assert.deepEqual(await escrito(), { eventos: 1, hilos: 1, avisos: 2 });
});

test("cambiar cualquier dato, o que lo cree otra persona, si es otro evento", async () => {
  const cambios: Partial<Evento>[] = [
    { titulo: "Posada de la otra cuadra" }, { descripcion: "Sin cobija" }, { inicia: EN_DIAS(2) }, { termina: EN_DIAS(5) }, { termina: null },
    { lugar: "Cancha del barrio" }, { direccion: "Calle 5 de Mayo 12" }, { lat: 19.0438 }, { lng: -98.1988 }, { cupo: 30 }, { cupo: null }, { foto: null },
  ];
  for (const cambio of cambios) {
    const { duena, crear, escrito } = await cuadra();
    const primero = await crear(duena);
    assert.notEqual((await crear(duena, cambio)).event_id, primero.event_id, JSON.stringify(cambio));
    assert.equal((await escrito()).eventos, 2, JSON.stringify(cambio));
  }
  const { duena, modera, crear } = await cuadra();
  const suyo = await crear(duena, { foto: null });
  assert.notEqual((await crear(modera, { foto: null })).event_id, suyo.event_id);
});

test("si el primero se cancelo, lo retiro moderacion o ya paso un dia, se crea de nuevo", async () => {
  for (const cambio of ["cancelado_at = now()", "oculto_por_moderacion = true", "created_at = now() - interval '25 hours'"]) {
    const { duena, crear, escrito, marcar } = await cuadra();
    const primero = await crear(duena);
    await marcar(cambio);
    assert.notEqual((await crear(duena)).event_id, primero.event_id, cambio);
    assert.equal((await escrito()).eventos, 2, cambio);
  }
});

test("se mira con la llave de los eventos tomada, antes de los topes", async () => {
  const cuerpo = await definicion(db, CREAR);
  const [llave, repetido, tope] = ["pg_advisory_xact_lock", "e.creado_por = v_viewer", "comunidades_limite('eventos_24h')"].map((t) => cuerpo.indexOf(t));
  assert.ok(llave! > 0 && llave! < repetido! && repetido! < tope!, `${llave} ${repetido} ${tope}`);
});

test("solo cambia esa funcion, con los mismos permisos; sobre una version que no conoce se detiene", async () => {
  const cambian = despues.filter((linea) => !antes.includes(linea)).map((linea) => linea.split(" | "));
  assert.equal(cambian.length, 1);
  assert.match(cambian[0]![0]!, /^crear_evento_comunidad\(/);
  assert.equal(antes.find((l) => l.startsWith("crear_evento_comunidad("))?.split(" | ")[3], cambian[0]![3]);
  assert.equal(antes.length, despues.length);
  const otra = (await definicion(db, CREAR)).replace("Faltan datos.", "Faltan  datos.");
  for (const [mover, dice] of [[() => aplicar(db, MIGRACION), /no es la revisada/], [() => revertir(db, REVERSION), /cambio despues/]] as const) {
    await sinDejarHuella(db, async () => {
      await db.exec(otra);
      await assert.rejects(mover(), dice);
    });
  }
});

test("se puede repetir, y el regreso la deja como estaba", async () => {
  await aplicar(db, MIGRACION);
  assert.deepEqual(await foto(db), despues);
  for (let vez = 0; vez < 2; vez++) {
    await revertir(db, REVERSION);
    assert.deepEqual(await foto(db), antes);
  }
  await aplicar(db, MIGRACION);
  assert.deepEqual(await foto(db), despues);
});