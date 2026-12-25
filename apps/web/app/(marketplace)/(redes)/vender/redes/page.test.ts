/**
 * Quién entra a «Mis redes» (vender/redes/page.tsx) y qué ve.
 *
 * Encendida, quien vende. Apagada, igual que «Cobros con tarjeta», no existe para nadie más
 * que para quien ya conectó alguna por su cuenta, que la sigue pudiendo ver, comprobar y
 * soltar. Cada red sale como la tiene la base: aquí no hay estados inventados.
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
  canales?: Fila[];
  /** Su WhatsApp, que vive en otra tabla. */
  numeros?: Fila[];
  /** Tabla -> cómo falla. */
  fallos?: Record<string, RespuestaFalsa>;
}

const antes = process.env[BANDERA];
afterEach(() => {
  if (antes === undefined) delete process.env[BANDERA];
  else process.env[BANDERA] = antes;
});

const SIN_BASE: RespuestaFalsa = { status: 503, body: { code: "PGRST000", message: "sin conexion con la base", details: null, hint: null } };
const SIN_TABLA: RespuestaFalsa = { status: 404, body: { code: "PGRST205", message: "Could not find the table in the schema cache", details: null, hint: null } };

const canal = (datos: Fila = {}): Fila => ({
  id: "c1", negocio_id: ANA, plataforma: "messenger", cuenta_id: "500000000000005", pagina_id: "500000000000005", nombre_mostrado: "Panadería Ana",
  estado: "activo", origen: "vendedor", conexion: "bien", ...datos,
});
const DEL_EQUIPO = canal({ id: "c2", plataforma: "instagram", nombre_mostrado: "@panaderia", origen: "equipo" });
const numero = (datos: Fila = {}): Fila => ({
  id: "c3", negocio_id: ANA, phone_number_id: "400000000000004", waba_id: "600000000000006", numero_mostrado: "+52 1 222 555 0101",
  estado: "activo", origen: "vendedor", conexion: "bien", ...datos,
});

async function cargar({ bandera, usuario = { id: ANA }, perfil = [{ es_vendedor: true }], canales = [], numeros = [], fallos }: Escena) {
  if (bandera === undefined) delete process.env[BANDERA];
  else process.env[BANDERA] = bandera;
  const { cliente, peticiones } = crearSupabaseFalso({ usuario, tablas: { profiles: perfil, canales_meta: canales, canales_whatsapp: numeros }, errores: fallos });
  const MisRedes = () => null;
  const { default: Pagina, metadata, maxDuration } = await cargarReal<{ default: () => Promise<unknown>; metadata: unknown; maxDuration?: number }>("app/(marketplace)/(redes)/vender/redes/page.tsx", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => cliente },
      "next/navigation": {
        notFound: () => { throw new Error("NEXT_NOT_FOUND"); },
        redirect: (destino: string) => { throw new Error(`NEXT_REDIRECT ${destino}`); },
      },
      "./mis-redes": { MisRedes },
    },
  });
  /** Lo que recibe la lista de redes. */
  const lista = async () => {
    const [una] = buscarElementos(await Pagina(), MisRedes);
    const { redes, sePuedeConectar } = una!.props as { redes: ConexionDeRed[]; sePuedeConectar: boolean };
    return { sePuedeConectar, redes: redes.map(({ red, estado, cuenta }) => [red, estado, cuenta]) };
  };
  return { Pagina, metadata, maxDuration, MisRedes, lista, peticiones };
}

for (const bandera of [undefined, "0", "true"]) {
  test(`con la bandera ${bandera ?? "sin poner"} no existe para quien no conectó ninguna por su cuenta, aunque venda`, async () => {
    const { Pagina, peticiones } = await cargar({ bandera, usuario: null });
    await assert.rejects(Pagina(), NO_EXISTE);
    assert.deepEqual(peticiones, [], "sin sesión no consulta nada");
    for (const canales of [[], [DEL_EQUIPO]]) await assert.rejects((await cargar({ bandera, canales, numeros: [numero({ origen: "equipo" })] })).Pagina(), NO_EXISTE);
    // La tabla puede no existir todavía: sigue siendo un 404 y no un error.
    await assert.rejects((await cargar({ bandera, fallos: { canales_meta: SIN_TABLA } })).Pagina(), NO_EXISTE);
  });
}

test("apagada, quien ya conectó alguna por su cuenta entra y ve solo las que tiene", async () => {
  for (const perfil of [[{ es_vendedor: true }], [{ es_vendedor: false }]]) {
    assert.deepEqual(await (await cargar({ perfil, canales: [canal()] })).lista(), { sePuedeConectar: false, redes: [["messenger", "conectado", "Panadería Ana"]] });
  }
  const dos = await cargar({ canales: [canal({ conexion: "desconectada" }), DEL_EQUIPO] });
  assert.deepEqual((await dos.lista()).redes, [["instagram", "conectado", "@panaderia"], ["messenger", "desconectado", "Panadería Ana"]]);
  assert.deepEqual((await (await cargar({ numeros: [numero()] })).lista()).redes, [["whatsapp", "conectado", "+52 1 222 555 0101"]]);
  const arbol = textoDe(await dos.Pagina());
  assert.match(arbol, /Por ahora no se pueden conectar más redes/);
  assert.doesNotMatch(arbol, /Recibe y contesta/);
});

test("encendida, quien dejó de vender sigue entrando si conectó alguna, y ya no puede conectar", async () => {
  const perfil = [{ es_vendedor: false }];
  assert.deepEqual(await (await cargar({ bandera: "1", perfil, canales: [canal()] })).lista(), { sePuedeConectar: false, redes: [["messenger", "conectado", "Panadería Ana"]] });
  await assert.rejects((await cargar({ bandera: "1", perfil, canales: [DEL_EQUIPO] })).Pagina(), NO_EXISTE);
});

test("lo que se pide desde aquí tiene un minuto: soltar una cuenta habla varias veces con Meta", async () => {
  assert.equal((await cargar({ bandera: "1" })).maxDuration, 60);
});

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
  const { Pagina } = await cargar({ bandera: "1", fallos: { profiles: SIN_BASE } });
  await assert.rejects(Pagina(), { name: "PostgrestError", code: "PGRST000" });
});

test("si no se pueden leer sus cuentas, falla en vez de decir que no tiene ninguna", async () => {
  for (const bandera of ["1", undefined]) {
    for (const tabla of ["canales_meta", "canales_whatsapp"]) {
      const { Pagina } = await cargar({ bandera, fallos: { [tabla]: SIN_BASE } });
      await assert.rejects(Pagina(), { name: "PostgrestError", code: "PGRST000" });
    }
  }
});

test("quien vende ve sus tres redes sin conectar, y cómo volver a Configuración", async () => {
  const perfil = [{ es_vendedor: true, nombre: "Ana Pérez", seller_type: "business", nombre_negocio: "Panadería Ana" }];
  const { Pagina, MisRedes, lista: laLista, peticiones } = await cargar({ bandera: "1", perfil });
  assert.equal((await laLista()).sePuedeConectar, true);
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

test("con una cuenta conectada la enseña en su red, y solo pide las de esa tienda", async () => {
  const { Pagina, MisRedes, peticiones } = await cargar({ bandera: "1", canales: [canal({ conexion: "conectando" })], numeros: [numero({ conexion: "reconectar" })] });
  const redes = buscarElementos(await Pagina(), MisRedes)[0]?.props?.redes as ConexionDeRed[];
  assert.deepEqual(redes.map(({ red, estado, cuenta }) => [red, estado, cuenta]), [
    ["instagram", "no_conectado", null], ["messenger", "conectando", "Panadería Ana"], ["whatsapp", "reconectar", "+52 1 222 555 0101"],
  ]);
  const suyas = peticiones.filter(({ recurso }) => recurso.startsWith("canales_"));
  assert.deepEqual(suyas.map(({ url }) => new URL(url).searchParams.get("negocio_id")), [`eq.${ANA}`, `eq.${ANA}`]);
  // Al navegador solo va lo que se pinta: ni los ids de la cuenta en Meta ni el de la fila.
  assert.doesNotMatch(JSON.stringify(redes), /500000000000005|400000000000004|600000000000006|c1|c3/);
});
