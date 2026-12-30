/**
 * Un WebView de Android sin actualizar (Chrome 90) no trae `signal.throwIfAborted` ni `signal.reason`.
 * Con la respuesta ya en la mano, cada lectura fallaba y las pantallas salian sin datos (VICINO-WEB-2B).
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { fetchConLimite, LIMITE_LECTURA_MS } from "./fetch-con-limite";

const SUPABASE = "https://sintetico.supabase.invalid";
const LECTURA = `${SUPABASE}/rest/v1/vicino_cobertura?select=modo`;

function comoChrome90(t: TestContext): void {
  for (const propiedad of ["throwIfAborted", "reason"] as const) {
    const previa = Object.getOwnPropertyDescriptor(AbortSignal.prototype, propiedad);
    assert.ok(previa, `este Node no trae ${propiedad}`);
    Object.defineProperty(AbortSignal.prototype, propiedad, { value: undefined, configurable: true });
    t.after(() => Object.defineProperty(AbortSignal.prototype, propiedad, previa));
  }
}

/** Nunca contesta; al cortarla rechaza como ese navegador, sin decir el motivo. */
const sinRespuesta: typeof fetch = (_url, init) =>
  new Promise((_responder, fallar) => {
    init?.signal?.addEventListener("abort", () => fallar(new DOMException("The user aborted a request.", "AbortError")), { once: true });
  });

test("una lectura que si contesto llega con sus datos", async (t) => {
  comoChrome90(t);
  const leer = fetchConLimite(async () => Response.json([{ modo: "pais" }]), SUPABASE);
  assert.deepEqual(await (await leer(LECTURA)).json(), [{ modo: "pais" }]);
});

test("la que se pasa de tiempo sigue diciendo que fue por tiempo", async (t) => {
  comoChrome90(t);
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 0 });
  const lectura = fetchConLimite(sinRespuesta, SUPABASE)(LECTURA);
  const revisada = assert.rejects(lectura, { name: "TimeoutError" });
  t.mock.timers.tick(LIMITE_LECTURA_MS);
  await revisada;
});

test("la que cancela la pantalla rechaza con un AbortError, antes o a la mitad", async (t) => {
  comoChrome90(t);
  const leer = fetchConLimite(sinRespuesta, SUPABASE);
  const pantalla = new AbortController();
  const revisada = assert.rejects(leer(LECTURA, { signal: pantalla.signal }), { name: "AbortError" });
  pantalla.abort();
  await revisada;
  await assert.rejects(leer(LECTURA, { signal: pantalla.signal }), { name: "AbortError" });
});

test("si se corta justo al terminar de llegar, no se entrega", async (t) => {
  comoChrome90(t);
  const pantalla = new AbortController();
  const leer = fetchConLimite(async () => {
    const respuesta = Response.json([]);
    respuesta.arrayBuffer = async () => { pantalla.abort(); return new ArrayBuffer(0); };
    return respuesta;
  }, SUPABASE);
  await assert.rejects(leer(LECTURA, { signal: pantalla.signal }), { name: "AbortError" });
});
