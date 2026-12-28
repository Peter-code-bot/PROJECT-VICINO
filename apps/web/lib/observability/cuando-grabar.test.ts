/**
 * Session Replay copia la pantalla entera al arrancar y otra vez cada minuto. En un teléfono modesto
 * eso deja la página sin responder, así que ahí no se graba, y en los demás se espera a que responda.
 * Se prueba en instrumentation-client.ts, que es quien lo arranca.
 */
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { setImmediate as turno } from "node:timers/promises";
import { cargarReal, espia } from "../pruebas/cargar-real";

interface Visita {
  /** Lo que el navegador dice tener, en GB: un equipo de 6 contesta 4. Safari y Firefox no lo dicen. */
  deviceMemory?: number;
  ruta?: string;
  consulta?: string;
  avisaCuandoEstaLibre?: boolean;
}

/** Abre la web y deja que la prueba decida cuándo termina de cargar y cuándo se desocupa. */
async function abrir({ deviceMemory, ruta = "/", consulta = "", avisaCuandoEstaLibre = true }: Visita) {
  const alCargar: Array<() => void> = [];
  const enEspera: Array<() => void> = [];
  const addIntegration = espia();
  const window = {
    location: { pathname: ruta, search: consulta },
    addEventListener: (_evento: string, aviso: () => void) => alCargar.push(aviso),
    ...(avisaCuandoEstaLibre && { requestIdleCallback: (aviso: () => void) => enEspera.push(aviso) }),
  };
  await cargarReal("instrumentation-client.ts", {
    stubs: {
      "@sentry/nextjs": { init: espia(), addIntegration, replayIntegration: () => "grabación", makeFetchTransport: () => ({}) },
      "@supabase/sentry-js-integration": { supabaseIntegration: () => ({}) },
      "./lib/observability/sentry-nativo": {},
    },
    globales: { window, document: { readyState: "interactive" }, navigator: { deviceMemory } },
  });
  mock.timers.enable({ apis: ["setTimeout"] });
  return {
    window,
    cargar: () => alCargar.forEach((aviso) => aviso()),
    desocupar: () => enEspera.splice(0).forEach((aviso) => aviso()),
    graba: async () => {
      await turno();
      return addIntegration.llamadas.length === 1;
    },
  };
}

afterEach(() => mock.timers.reset());

test("no graba hasta que la página cargó, pasaron tres segundos y el navegador quedó libre", async () => {
  const visita = await abrir({ deviceMemory: 8 });
  mock.timers.tick(60_000);
  assert.equal(await visita.graba(), false, "sin cargar");
  visita.cargar();
  mock.timers.tick(2_999);
  visita.desocupar();
  assert.equal(await visita.graba(), false, "recién cargada");
  mock.timers.tick(1);
  assert.equal(await visita.graba(), false, "ocupada");
  visita.desocupar();
  assert.equal(await visita.graba(), true);
});

test("en Safari, que no dice su memoria ni avisa cuándo está libre, también graba", async () => {
  const visita = await abrir({ avisaCuandoEstaLibre: false });
  visita.cargar();
  mock.timers.tick(3_000);
  mock.timers.tick(1);
  assert.equal(await visita.graba(), true);
});

test("si el navegador dice 4 GB o menos, no graba", async () => {
  for (const deviceMemory of [2, 4]) {
    const visita = await abrir({ deviceMemory });
    visita.cargar();
    mock.timers.tick(3_000);
    visita.desocupar();
    assert.equal(await visita.graba(), false, `${deviceMemory} GB`);
    mock.timers.reset();
  }
});

test("si mientras bajaba la grabación la persona llegó a pagar, no graba", async () => {
  const visita = await abrir({ deviceMemory: 8, ruta: "/chat/1" });
  visita.cargar();
  mock.timers.tick(3_000);
  visita.desocupar();
  visita.window.location.pathname = "/pagar/1";
  assert.equal(await visita.graba(), false);
});

test("quien abre un enlace de pago sin sesión cae en iniciar sesión: ahí tampoco graba", async () => {
  for (const [consulta, graba] of [["?next=%2Fpagar%2F1", false], ["?next=%2Fchat%2F1", true]] as const) {
    const visita = await abrir({ deviceMemory: 8, ruta: "/login", consulta });
    visita.cargar();
    mock.timers.tick(3_000);
    visita.desocupar();
    assert.equal(await visita.graba(), graba, consulta);
    mock.timers.reset();
  }
});
