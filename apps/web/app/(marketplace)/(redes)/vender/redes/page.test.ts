/**
 * Quién entra a «Mis redes» (vender/redes/page.tsx) y qué ve hoy.
 *
 * Apagada no existe, igual que «Cobros con tarjeta». Encendida, solo para quien vende,
 * y las tres redes salen sin conectar: aquí no hay estados inventados.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../../../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../../../lib/pruebas/supabase-falso";
import type { ConexionDeRed } from "../../../../../lib/redes/estados-de-conexion";

const ANA = "30000000-0000-4000-8000-000000000001";
const BANDERA = "NEXT_PUBLIC_VICINO_CONECTAR_REDES";
const NO_EXISTE = { message: "NEXT_NOT_FOUND" };

interface Escena {
  bandera?: string;
  usuario?: { id: string } | null;
  perfil?: Fila[];
  fallo?: RespuestaFalsa;
}

const antes = process.env[BANDERA];
afterEach(() => {
  if (antes === undefined) delete process.env[BANDERA];
  else process.env[BANDERA] = antes;
});

async function cargar({ bandera, usuario = { id: ANA }, perfil = [{ es_vendedor: true }], fallo }: Escena) {
  if (bandera === undefined) delete process.env[BANDERA];
  else process.env[BANDERA] = bandera;
  const { cliente, peticiones } = crearSupabaseFalso({ usuario, tablas: { profiles: perfil }, errores: fallo && { profiles: fallo } });
  const MisRedes = () => null;
  const { default: Pagina, metadata } = await cargarReal<{ default: () => Promise<unknown>; metadata: unknown }>("app/(marketplace)/(redes)/vender/redes/page.tsx", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => cliente },
      "next/navigation": {
        notFound: () => { throw new Error("NEXT_NOT_FOUND"); },
        redirect: (destino: string) => { throw new Error(`NEXT_REDIRECT ${destino}`); },
      },
      "./mis-redes": { MisRedes },
    },
  });
  return { Pagina, metadata, MisRedes, peticiones };
}

for (const bandera of [undefined, "0", "true"]) {
  test(`con la bandera ${bandera ?? "sin poner"} no existe, ni para quien vende, y no consulta nada`, async () => {
    const { Pagina, peticiones } = await cargar({ bandera });
    await assert.rejects(Pagina(), NO_EXISTE);
    assert.deepEqual(peticiones, []);
  });
}

test("apagada, la pestaña tampoco la nombra", async () => {
  assert.deepEqual((await cargar({})).metadata, {});
  assert.deepEqual((await cargar({ bandera: "1" })).metadata, { title: "Mis redes" });
});

test("sin sesión manda a entrar y de vuelta aquí", async () => {
  const { Pagina, peticiones } = await cargar({ bandera: "1", usuario: null });
  await assert.rejects(Pagina(), { message: "NEXT_REDIRECT /login?next=/vender/redes" });
  assert.deepEqual(peticiones, []);
});

for (const [caso, perfil] of [
  ["no vende", [{ es_vendedor: false }]],
  ["no se sabe si vende", [{ es_vendedor: null }]],
  ["no tiene perfil", []],
] as const) {
  test(`si ${caso}, no existe`, async () => {
    const { Pagina } = await cargar({ bandera: "1", perfil: [...perfil] });
    await assert.rejects(Pagina(), NO_EXISTE);
  });
}

test("si no se puede leer el perfil, falla en vez de decir que la página no existe", async () => {
  const { Pagina } = await cargar({ bandera: "1", fallo: { status: 503, body: { code: "PGRST000", message: "sin conexion con la base", details: null, hint: null } } });
  await assert.rejects(Pagina(), { name: "PostgrestError", code: "PGRST000" });
});

test("quien vende ve sus tres redes sin conectar, y cómo volver a Configuración", async () => {
  const perfil = [{ es_vendedor: true, nombre: "Ana Pérez", seller_type: "business", nombre_negocio: "Panadería Ana" }];
  const { Pagina, MisRedes, peticiones } = await cargar({ bandera: "1", perfil });
  const arbol = await Pagina();

  const [lista] = buscarElementos(arbol, MisRedes);
  assert.ok(lista, "no sale la lista de redes");
  assert.deepEqual((lista.props?.redes as ConexionDeRed[]).map(({ red, estado, cuenta }) => [red, estado, cuenta]), [
    ["instagram", "no_conectado", null], ["messenger", "no_conectado", null], ["whatsapp", "no_conectado", null],
  ]);
  // Al cambiar de cuenta no puede quedarse en pantalla el error de la anterior.
  assert.equal(lista.key, ANA);
  // La pregunta de a qué tienda se conecta una cuenta usa el nombre que ven los demás.
  assert.equal(lista.props?.tienda, "Panadería Ana");

  assert.equal(textoDe(buscarElementos(arbol, "h1")), "Mis redes");
  assert.equal(buscarPorProp(arbol, "href", "/configuracion").length, 1);
  assert.equal(new URL(peticiones[0]!.url).searchParams.get("id"), `eq.${ANA}`);
});
