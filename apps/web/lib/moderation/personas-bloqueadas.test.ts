/**
 * La lista de «Personas bloqueadas». La base esconde a quien bloqueaste también de ti, así
 * que su nombre se lee con el cliente de servicio, que se salta todas las reglas: aquí se
 * comprueba que solo recibe los ids de tus bloqueos y que solo se le pide nombre y foto.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../pruebas/supabase-falso";

type Lector = typeof import("./personas-bloqueadas");

const YO = "10000000-0000-4000-8000-000000000001";
const ANA = "10000000-0000-4000-8000-000000000002";
const TALLER = "10000000-0000-4000-8000-000000000003";
const bloqueo = (blocked_id: string): Fila => ({ blocked_id });
const perfil = (id: string, datos: Fila = {}): Fila => ({
  id, nombre: "Ana Torres", foto: "https://fotos.invalid/ana.jpg", es_vendedor: false, seller_type: null, nombre_negocio: null, is_hidden: false, ...datos,
});
const DE_ANA = perfil(ANA);
const DEL_TALLER = perfil(TALLER, { nombre: "Luis Rey", foto: null, es_vendedor: true, seller_type: "business", nombre_negocio: "Taller Rey" });

interface Caso {
  bloqueos?: Fila[];
  falloBloqueos?: RespuestaFalsa;
  perfiles?: Fila[];
  falloPerfiles?: RespuestaFalsa;
  /** Sin la llave, crear el cliente de servicio lanza. */
  sinServicio?: boolean;
}

async function leer({ bloqueos = [bloqueo(TALLER), bloqueo(ANA)], falloBloqueos, perfiles = [DE_ANA, DEL_TALLER], falloPerfiles, sinServicio }: Caso = {}) {
  const sesion = crearSupabaseFalso({ usuario: { id: YO }, tablas: { user_blocks: bloqueos }, errores: falloBloqueos ? { user_blocks: falloBloqueos } : {} });
  const servicio = crearSupabaseFalso({ usuario: null, tablas: { profiles: perfiles }, errores: falloPerfiles ? { profiles: falloPerfiles } : {} });
  const sentry = sentryEspia();
  const { leerPersonasBloqueadas } = await cargarReal<Lector>("lib/moderation/personas-bloqueadas.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/supabase/admin": { createAdminClient: () => { if (sinServicio) throw new Error("supabaseKey is required."); return servicio.cliente; } },
    },
  });
  const personas = await leerPersonasBloqueadas(sesion.cliente as unknown as Parameters<Lector["leerPersonasBloqueadas"]>[0], YO);
  const consultas = (peticiones: typeof sesion.peticiones) =>
    peticiones.map(({ metodo, recurso, url }) => ({ metodo, recurso, ...Object.fromEntries(new URL(url).searchParams) }) as Record<string, string>);
  return { personas, avisos: sentry.captureException.llamadas, conSesion: consultas(sesion.peticiones), conServicio: consultas(servicio.peticiones) };
}

const FALLO: RespuestaFalsa = { status: 503, body: { code: "PGRST000", message: "sin conexion con la base" } };

test("salen con su nombre público y su foto, en el orden de los bloqueos", async () => {
  const { personas, avisos } = await leer();
  assert.deepEqual(personas, [
    { id: TALLER, nombre: "Taller Rey", foto: null },
    { id: ANA, nombre: "Ana Torres", foto: "https://fotos.invalid/ana.jpg" },
  ]);
  assert.deepEqual(avisos, []);
});

test("los bloqueos se leen con la sesión, solo los propios y primero los recientes", async () => {
  const { conSesion } = await leer();
  assert.deepEqual(conSesion, [
    { metodo: "GET", recurso: "user_blocks", select: "blocked_id", blocker_id: `eq.${YO}`, order: "created_at.desc" },
  ]);
});

test("al cliente de servicio solo se le piden nombre y foto de esos ids", async () => {
  const { conServicio } = await leer();
  assert.deepEqual(conServicio, [
    { metodo: "GET", recurso: "profiles", select: "id,nombre,foto,es_vendedor,seller_type,nombre_negocio,is_hidden", id: `in.(${TALLER},${ANA})` },
  ]);
});

test("sin bloqueos no se usa el cliente de servicio", async () => {
  const { personas, conServicio } = await leer({ bloqueos: [] });
  assert.deepEqual(personas, []);
  assert.deepEqual(conServicio, []);
});

test("con muchos bloqueos los nombres se piden por partes y no falta nadie", async () => {
  const ids = Array.from({ length: 230 }, (_, n) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`);
  const { personas, conServicio } = await leer({ bloqueos: ids.map(bloqueo), perfiles: ids.map((id) => perfil(id)) });
  const partes = conServicio.map(({ id = "" }) => id.slice("in.(".length, -1).split(","));
  assert.deepEqual(partes.map(({ length }) => length).sort(), [100, 100, 30]);
  assert.deepEqual(partes.flat().sort(), ids);
  assert.deepEqual(personas?.map(({ id }) => id), ids);
  assert.ok(personas?.every(({ nombre }) => nombre === "Ana Torres"));
});

for (const [caso, opciones] of [["no está", { sinServicio: true }], ["falla", { falloPerfiles: FALLO }]] as const) {
  test(`si el cliente de servicio ${caso}, la lista sale igual, sin nombres`, async () => {
    const { personas, avisos } = await leer(opciones);
    assert.deepEqual(personas, [
      { id: TALLER, nombre: "Persona bloqueada", foto: null },
      { id: ANA, nombre: "Persona bloqueada", foto: null },
    ]);
    assert.equal(avisos.length, 1, "el fallo queda en Sentry");
  });
}

test("de una cuenta suspendida, o que ya no tiene perfil, no se dice el nombre", async () => {
  const { personas } = await leer({ perfiles: [perfil(ANA, { is_hidden: true })] });
  assert.deepEqual(personas, [
    { id: TALLER, nombre: "Persona bloqueada", foto: null },
    { id: ANA, nombre: "Persona bloqueada", foto: null },
  ]);
});

test("si no se pueden leer los bloqueos no se dice que no hay ninguno", async () => {
  const { personas, avisos, conServicio } = await leer({ falloBloqueos: FALLO });
  assert.equal(personas, null);
  assert.equal(avisos.length, 1);
  assert.deepEqual(conServicio, []);
});
