/**
 * La lista de «Mis solicitudes»: lo que ya se vio sale enseguida, un fallo no se confunde con «no has pedido nada»
 * y lo que llega tarde no pisa lo nuevo.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, espia } from "../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../lib/pruebas/supabase-falso";

type Gancho = typeof import("./use-mis-solicitudes");

const YO = "00000000-0000-4000-8000-0000000000a1";
const CLAVE = `mis-solicitudes:${YO}`;
const FALLO: RespuestaFalsa = { status: 500, body: { code: "57014", message: "sintético", details: null, hint: null } };

const solicitud = (n: number): Fila => ({
  id: `s${n}`, title: `Solicitud ${n}`, description: null, budget_estimated: null, status: "closed", expires_at: "2026-12-20T18:00:00Z",
  purchase_request_categories: [], request_responses: [],
});
const varias = (cuantas: number) => Array.from({ length: cuantas }, (_, i) => solicitud(i + 1));

/** `contesta`: lo que pasa con cada petición, en orden. Sin él, la base contesta con `filas`. */
async function abrir(filas: Fila[], sesion = new Map<string, unknown>()) {
  const base = { filas, contesta: undefined as (() => RespuestaFalsa | undefined | Promise<RespuestaFalsa | undefined>) | undefined };
  const reportarError = espia<[unknown, object]>();
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: { id: YO }, tablas: { purchase_requests: () => base.filas }, alPedir: () => base.contesta?.() });
  const pintor = pintorDeCliente();
  const { react, correr, salir } = conEfectos(pintor.react);
  const senal = { refrescar: () => {} };
  const { useMisSolicitudes } = await cargarReal<Gancho>("hooks/use-mis-solicitudes.ts", {
    stubs: {
      react,
      "@/lib/observability/reportar": { reportarError },
      "@/components/layout/session-data-provider": {
        useSessionUI: (clave: string, inicial: unknown) => [sesion.has(clave) ? sesion.get(clave) : inicial, (valor: unknown) => { sesion.set(clave, valor); }],
      },
      "@/lib/supabase/client": { createClient: () => cliente },
      "./use-request-page": { useRefreshSignal: (refrescar: () => void) => { senal.refrescar = refrescar; } },
    },
  });
  const props = { revision: 0 };
  const vista = pintor.montar(() => useMisSolicitudes(YO, props.revision), null);
  const ver = () => vista.arbol() as ReturnType<Gancho["useMisSolicitudes"]>;
  const respirar = async () => { for (let i = 0; i < 30; i++) await new Promise((listo) => setImmediate(listo)); };
  /** Pinta, corre los efectos y espera a lo que contesten. */
  const asentar = async () => { ver(); correr(); await respirar(); return ver(); };
  const resumen = () => { const { solicitudes, hayMas, cargando, error } = ver(); return { ids: solicitudes?.map(({ id }) => id) ?? null, hayMas, cargando, error }; };
  return {
    base, sesion, props, ver, resumen, asentar, respirar, salir, refrescar: () => senal.refrescar(),
    reportes: () => reportarError.llamadas.length,
    limites: () => peticiones.map(({ url }) => new URL(url).searchParams.get("limit")),
  };
}

test("la primera vez carga, y lo que llegó se queda para la próxima", async () => {
  const lista = await abrir(varias(2));
  assert.deepEqual(lista.resumen(), { ids: null, hayMas: false, cargando: true, error: false });
  await lista.asentar();
  assert.deepEqual(lista.resumen(), { ids: ["s1", "s2"], hayMas: false, cargando: false, error: false });
  const otraVez = await abrir(varias(3), lista.sesion);
  assert.deepEqual(otraVez.resumen(), { ids: ["s1", "s2"], hayMas: false, cargando: false, error: false }, "sale sin esperar");
  await otraVez.asentar();
  assert.deepEqual(otraVez.resumen().ids, ["s1", "s2", "s3"], "y se pone al día");
});

test("si no cargó, lo dice en vez de enseñarla vacía, y se puede reintentar", async () => {
  const lista = await abrir(varias(1));
  lista.base.contesta = () => FALLO;
  await lista.asentar();
  assert.deepEqual([lista.resumen(), lista.reportes()], [{ ids: null, hayMas: false, cargando: false, error: true }, 1]);
  lista.base.contesta = undefined;
  lista.ver().reintentar();
  assert.deepEqual(lista.resumen(), { ids: null, hayMas: false, cargando: true, error: false });
  await lista.respirar();
  assert.deepEqual(lista.resumen(), { ids: ["s1"], hayMas: false, cargando: false, error: false });
});

test("un corte de red se avisa, pero no se reporta", async () => {
  const lista = await abrir(varias(1));
  lista.base.contesta = () => { throw new TypeError("Failed to fetch"); };
  await lista.asentar();
  assert.deepEqual([lista.resumen().error, lista.reportes()], [true, 0]);
});

test("si al ponerla al día falla, lo que ya se veía se queda sin avisos", async () => {
  const lista = await abrir(varias(2));
  await lista.asentar();
  lista.base.contesta = () => FALLO;
  lista.refrescar();
  await lista.respirar();
  assert.deepEqual(lista.resumen(), { ids: ["s1", "s2"], hayMas: false, cargando: false, error: false });
  assert.equal(lista.reportes(), 1);
});

test("«Cargar más» pide más sin quitar las que ya están, y al volver siguen todas", async () => {
  const lista = await abrir(varias(20));
  await lista.asentar();
  assert.deepEqual([lista.resumen().ids?.length, lista.resumen().hayMas], [12, true]);
  lista.base.contesta = () => FALLO;
  lista.ver().cargarMas();
  assert.deepEqual([lista.resumen().ids?.length, lista.resumen().cargando], [12, true]);
  await lista.asentar();
  assert.deepEqual([lista.resumen().ids?.length, lista.resumen().error], [12, true], "se avisa: la persona las pidió");
  lista.base.contesta = undefined;
  lista.ver().reintentar();
  await lista.respirar();
  assert.deepEqual([lista.resumen().ids?.length, lista.resumen().hayMas, lista.resumen().error], [20, false, false]);
  assert.deepEqual(lista.limites(), ["13", "25", "25"]);
  const alVolver = await abrir(varias(20), lista.sesion);
  await alVolver.asentar();
  assert.deepEqual([alVolver.resumen().ids?.length, alVolver.limites()], [20, ["25"]]);
});

test("lo que contesta tarde no pisa lo que llegó después", async () => {
  const lista = await abrir(varias(1));
  let soltar = (_: RespuestaFalsa) => {};
  lista.base.contesta = () => new Promise((listo) => { soltar = listo; });
  await lista.asentar();
  lista.base.contesta = undefined;
  lista.base.filas = varias(3);
  lista.refrescar();
  await lista.respirar();
  assert.equal(lista.resumen().ids?.length, 3);
  soltar({ status: 200, body: varias(1) });
  await lista.respirar();
  assert.equal(lista.resumen().ids?.length, 3);
});

test("al salir de la pantalla, lo que llegue ya no se guarda", async () => {
  const lista = await abrir(varias(1));
  let soltar = (_: RespuestaFalsa) => {};
  lista.base.contesta = () => new Promise((listo) => { soltar = listo; });
  await lista.asentar();
  lista.salir();
  soltar({ status: 200, body: varias(1) });
  await lista.respirar();
  assert.equal(lista.sesion.has(CLAVE), false);
});

test("al publicar otra, sale sin recargar", async () => {
  const lista = await abrir(varias(1));
  await lista.asentar();
  lista.base.filas = varias(2);
  lista.props.revision = 1;
  await lista.asentar();
  assert.deepEqual(lista.resumen().ids, ["s1", "s2"]);
});
