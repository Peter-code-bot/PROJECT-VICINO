// Reintentos del aviso del teléfono, con un reloj falso. Corre con `deno test` y con
// `pnpm exec tsx --test supabase/functions/send-push/reintentos.test.ts`.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { conReintentos } from "./reintentos.ts";

/** Un servicio que contesta lo que diga la lista, en orden, y un reloj que solo avanza cuando se espera. */
function escenario(t: TestContext, respuestas: Array<() => Response>) {
  t.mock.method(console, "warn", () => {});
  const s = { ahora: 0, pedidas: 0, esperas: [] as number[], plazos: [] as number[] };
  const pedir = (_: AbortSignal): Promise<Response> => {
    const respuesta = respuestas[s.pedidas++];
    return new Promise((ok) => ok(respuesta()));
  };
  const reloj = {
    ahora: () => s.ahora,
    esperar: (ms: number) => { s.esperas.push(ms); s.ahora += ms; return Promise.resolve(); },
    plazo: (ms: number) => { s.plazos.push(ms); return new AbortController().signal; },
  };
  return { s, pedir, reloj };
}
const con = (status: number, headers?: Record<string, string>) => () => new Response(`cuerpo ${status}`, { status, headers });
const sinRed = () => { throw new TypeError("sin red"); };

test("si contesta bien a la primera, no espera ni repite", async (t) => {
  const { s, pedir, reloj } = escenario(t, [con(200)]);
  assert.equal((await conReintentos(pedir, 10_000, reloj)).status, 200);
  assert.deepEqual([s.pedidas, s.esperas], [1, []]);
});

test("un fallo pasajero se vuelve a pedir tras una espera corta", async (t) => {
  for (const fallo of [sinRed, con(429), con(500), con(502), con(503), con(504)]) {
    const { s, pedir, reloj } = escenario(t, [fallo, con(200)]);
    assert.equal((await conReintentos(pedir, 10_000, reloj)).status, 200);
    assert.deepEqual([s.pedidas, s.esperas], [2, [500]]);
  }
});

test("son dos reintentos y ni uno mas; el ultimo fallo llega entero", async (t) => {
  const { s, pedir, reloj } = escenario(t, [sinRed, con(429), con(503), con(200)]);
  const ultima = await conReintentos(pedir, 10_000, reloj);
  assert.deepEqual([ultima.status, await ultima.text()], [503, "cuerpo 503"]);
  assert.deepEqual([s.pedidas, s.esperas], [3, [500, 1_000]]);

  const muda = escenario(t, [con(503), sinRed, sinRed, con(200)]);
  await assert.rejects(conReintentos(muda.pedir, 10_000, muda.reloj), /sin red/);
  assert.equal(muda.s.pedidas, 3);
});

test("lo que no es pasajero no se repite", async (t) => {
  for (const status of [400, 401, 403, 404]) {
    const { s, pedir, reloj } = escenario(t, [con(status), con(200)]);
    const respuesta = await conReintentos(pedir, 10_000, reloj);
    assert.deepEqual([respuesta.status, await respuesta.text(), s.pedidas], [status, `cuerpo ${status}`, 1]);
  }
});

test("con el servicio colgado se rinde antes del limite", async (t) => {
  for (const [limite, plazos] of [
    [10_000, [3_000, 3_000, 2_500]],
    [9_000, [3_000, 3_000, 1_500]],
    [8_000, [3_000, 3_000]], // el tercero no tendria ni un segundo
    [4_500, [3_000, 1_000]],
    [3_000, [3_000]],
  ] as const) {
    const { s, reloj } = escenario(t, []);
    const colgado = (): Promise<Response> => {
      s.ahora += s.plazos.at(-1)!;
      return Promise.reject(new DOMException("se acabo el plazo", "TimeoutError"));
    };
    await assert.rejects(conReintentos(colgado, limite, reloj), { name: "TimeoutError" });
    assert.deepEqual(s.plazos, plazos, `limite ${limite}`);
    assert.ok(s.ahora <= limite, `${s.ahora} <= ${limite}`);
  }
});

test("el primer intento se hace siempre y con su plazo entero; los demas, solo si caben", async (t) => {
  const { s, pedir, reloj } = escenario(t, [con(503), con(200)]);
  s.ahora = 12_000;
  assert.equal((await conReintentos(pedir, 10_000, reloj)).status, 503);
  assert.deepEqual([s.pedidas, s.plazos], [1, [3_000]]);
});

test("si el servicio dice cuanto esperar se le hace caso, y si no cabe no se repite", async (t) => {
  for (const [pide, esperas, status] of [
    ["2", [2_000], 200],
    ["0", [500], 200],
    ["60", [], 429],
    ["Wed, 23 Dec 2026 20:00:00 GMT", [500], 200],
    ["-5", [500], 200],
  ] as const) {
    const { s, pedir, reloj } = escenario(t, [con(429, { "retry-after": pide }), con(200)]);
    assert.equal((await conReintentos(pedir, 10_000, reloj)).status, status, pide);
    assert.deepEqual(s.esperas, esperas, pide);
  }
});

test("la respuesta que se descarta se cierra", async (t) => {
  let cerrada = 0;
  const abierta = () => new Response(new ReadableStream({ cancel: () => { cerrada++; } }), { status: 503 });
  const { pedir, reloj } = escenario(t, [abierta, abierta, con(200)]);
  await conReintentos(pedir, 10_000, reloj);
  assert.equal(cerrada, 2);

  // Y una que se corto a medias tampoco frena el reintento.
  const cortada = () => new Response(new ReadableStream({ start: (c) => c.error(new Error("cortada")) }), { status: 500 });
  const otra = escenario(t, [cortada, con(200)]);
  assert.equal((await conReintentos(otra.pedir, 10_000, otra.reloj)).status, 200);
});

test("con el reloj de verdad espera, vuelve a pedir y corta a quien no contesta", async (t) => {
  t.mock.method(console, "warn", () => {});
  const vivo = setTimeout(() => {}, 9_000); // el plazo, solo, no mantiene despierto a node
  const antes = performance.now();
  let pedidas = 0;
  try {
    await assert.rejects(
      conReintentos((senal) => {
        if (++pedidas === 1) return Promise.reject(new TypeError("sin red"));
        return new Promise((_, no) => senal.addEventListener("abort", () => no(senal.reason)));
      }, antes + 1_700),
      { name: "TimeoutError" },
    );
    const tardo = performance.now() - antes;
    assert.equal(pedidas, 2);
    assert.ok(tardo > 1_500 && tardo < 2_900, `${tardo} ms`);
  } finally {
    clearTimeout(vivo);
  }
});
