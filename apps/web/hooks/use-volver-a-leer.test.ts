/**
 * Un cobro que empieza o que falla no le avisa al chat: la tarjeta tiene que preguntar. Solo mientras dura, con la
 * pantalla a la vista y con tope; y sin nada que esperar, ni una consulta.
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { cargarReal } from "../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../lib/pruebas/pintar-cliente";
import { abrirTarjeta, RECLAMO } from "../lib/pruebas/tarjeta-de-pago";
import { ESTADOS_ORDEN, type EstadoOrden } from "../lib/pagos/tipos";

const AHORA = Date.parse("2026-12-27T18:00:00.000Z");
const SEGUNDO = 1_000;
const MINUTO = 60 * SEGUNDO;
const relojFalso = (t: TestContext) => t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: AHORA });

/** Quien espera, con su reloj. `tarda` es lo que tarda en llegar cada lectura; con null no llega ninguna. */
async function esperando(t: TestContext, i: { espera: string | null; tarda: number | null }) {
  relojFalso(t);
  const pintor = pintorDeCliente();
  const { react, correr, salir } = conEfectos(pintor.react);
  t.after(salir);
  let alVerse = () => {};
  const documento = { visibilityState: "visible", addEventListener: (_: string, f: () => void) => { alVerse = f; }, removeEventListener: () => {} };
  const { useVolverALeer } = await cargarReal<typeof import("./use-volver-a-leer")>("hooks/use-volver-a-leer.ts", { stubs: { react }, globales: { document: documento } });
  const props = { espera: i.espera, leido: {}, tarda: i.tarda };
  /** Segundos desde que empezo la prueba en los que se pidio volver a leer. */
  const pedidas: number[] = [];
  const leer = () => {
    pedidas.push((Date.now() - AHORA) / SEGUNDO);
    if (props.tarda !== null) setTimeout(() => { props.leido = {}; pintar(); }, props.tarda);
  };
  const gancho = pintor.montar((p: typeof props) => useVolverALeer(p.espera, p.leido, leer), props);
  function pintar() {
    gancho.arbol();
    correr();
  }
  pintar();
  return {
    pedidas,
    cambia: (espera: string | null) => { props.espera = espera; pintar(); },
    tarda: (ms: number | null) => { props.tarda = ms; },
    seVe: (si: boolean) => { documento.visibilityState = si ? "visible" : "hidden"; alVerse(); },
    /** De un segundo en un segundo, como pasa el tiempo de verdad. */
    pasa: (ms: number) => { for (let ido = 0; ido < ms; ido += SEGUNDO) t.mock.timers.tick(SEGUNDO); },
    pintar,
    salir,
  };
}

test("pregunta cada pocos segundos, después más despacio, y a la hora se rinde", async (t) => {
  const { pedidas, pasa } = await esperando(t, { espera: "cobro", tarda: SEGUNDO });
  pasa(3 * 60 * MINUTO);
  assert.deepEqual(pedidas.slice(0, 3), [5, 11, 17], "5 segundos desde que llega cada lectura");
  const pausas = pedidas.slice(1).map((cuando, n) => cuando - pedidas[n]!);
  assert.deepEqual([...new Set(pausas)], [6, 31]);
  assert.ok(pedidas.filter((cuando) => cuando > 11 * 60).length <= 100, "pasados los primeros minutos, dos por minuto");
  assert.ok(pedidas.at(-1)! <= 60 * 60, `la última, al minuto ${pedidas.at(-1)! / 60}`);
  assert.ok(pedidas.length <= 210, `fueron ${pedidas.length}`);
});

test("sin nada que esperar no pregunta nunca", async (t) => {
  const { pedidas, pasa, cambia } = await esperando(t, { espera: null, tarda: 0 });
  pasa(2 * 60 * MINUTO);
  assert.deepEqual(pedidas, []);
  cambia("cobro");
  pasa(5 * SEGUNDO);
  cambia(null);
  pasa(10 * MINUTO);
  assert.equal(pedidas.length, 1, "y en cuanto termina la espera, deja de preguntar");
});

test("con mala señal no descarta la lectura que viene en camino, y si se pierde pide otra", async (t) => {
  const { pedidas, pasa, tarda } = await esperando(t, { espera: "cobro", tarda: 40 * SEGUNDO });
  pasa(49 * SEGUNDO);
  assert.deepEqual(pedidas, [5], "la primera llega a los 45: antes no se pide otra");
  tarda(null);
  pasa(SEGUNDO);
  assert.deepEqual(pedidas, [5, 50]);
  pasa(45 * SEGUNDO);
  assert.deepEqual(pedidas, [5, 50, 95]);
});

test("con la pantalla tapada no pregunta; al volver sigue, con el tope otra vez entero", async (t) => {
  const { pedidas, pasa, seVe } = await esperando(t, { espera: "cobro", tarda: 0 });
  seVe(false);
  pasa(90 * MINUTO);
  assert.deepEqual(pedidas, []);
  seVe(true);
  pasa(5 * SEGUNDO);
  assert.deepEqual(pedidas, [90 * 60 + 5]);
});

test("al salir de la pantalla ya no pregunta", async (t) => {
  const { pedidas, pasa, salir } = await esperando(t, { espera: "cobro", tarda: 0 });
  salir();
  pasa(MINUTO);
  assert.deepEqual(pedidas, []);
});

/** Lo que pide la tarjeta en los siguientes segundos con la orden en ese estado. */
async function pregunta(t: TestContext, rol: "comprador" | "vendedor", estado: EstadoOrden): Promise<number> {
  const tarjeta = await abrirTarjeta(t, { rol, orden: { estado }, reclamo: estado === "en_disputa" ? RECLAMO : undefined });
  t.mock.timers.tick(5 * SEGUNDO);
  return tarjeta.lecturas.llamadas.length;
}

test("la tarjeta solo pregunta mientras se cobra: en los demás estados, nada", async (t) => {
  relojFalso(t);
  for (const estado of ESTADOS_ORDEN) {
    for (const rol of ["comprador", "vendedor"] as const) {
      assert.equal(await pregunta(t, rol, estado), estado === "captura_pendiente" ? 1 : 0, `${rol} ${estado}`);
    }
  }
});

test("quien compra se entera solo de que le empezaron a cobrar, desde que pide su código y aunque ya lo haya ocultado", async (t) => {
  relojFalso(t);
  const tarjeta = await abrirTarjeta(t, {
    rol: "comprador",
    contesta: () => ({ datos: { codigo: "048213", vence_at: new Date(AHORA + 60 * MINUTO).toISOString(), revelaciones_restantes: 9 } }),
  });
  await tarjeta.tocar("Ya estoy con el vendedor");
  t.mock.timers.tick(5 * SEGUNDO);
  assert.equal(tarjeta.lecturas.llamadas.length, 1);
  await tarjeta.tocar("Ocultar código");
  tarjeta.seLee();
  t.mock.timers.tick(5 * SEGUNDO);
  assert.equal(tarjeta.lecturas.llamadas.length, 2, "el código ya se lo dio: le pueden cobrar");
  // Se cobra, y falla: sigue preguntando hasta saber en que quedo, y ahi termina.
  tarjeta.seLee({ estado: "captura_pendiente" });
  t.mock.timers.tick(5 * SEGUNDO);
  assert.equal(tarjeta.lecturas.llamadas.length, 3);
  tarjeta.seLee({ estado: "captura_fallida" });
  t.mock.timers.tick(MINUTO);
  assert.equal(tarjeta.lecturas.llamadas.length, 3);
});

test("con el código vencido ya no hay cobro que esperar", async (t) => {
  relojFalso(t);
  const tarjeta = await abrirTarjeta(t, {
    rol: "comprador",
    contesta: () => ({ datos: { codigo: "048213", vence_at: new Date(AHORA + 2 * MINUTO).toISOString(), revelaciones_restantes: 9 } }),
  });
  await tarjeta.tocar("Ya estoy con el vendedor");
  t.mock.timers.tick(3 * MINUTO);
  tarjeta.seLee();
  const antes = tarjeta.lecturas.llamadas.length;
  t.mock.timers.tick(5 * MINUTO);
  assert.equal(tarjeta.lecturas.llamadas.length, antes);
});
