import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../pruebas/cargar-real";

type Topes = typeof import("./topes");

const cargar = () => cargarReal<Topes>("lib/redes/topes.ts");
const nunca = () => new Promise<never>(() => {});
const SE_ACABO = new DOMException("Se acabó", "TimeoutError");

test("antes del tope da lo que dé la promesa, sea un valor o un error", async () => {
  const { antesDe } = await cargar();
  const tope = new AbortController().signal;
  assert.equal(await antesDe(tope, Promise.resolve("listo")), "listo");
  const suyo = new Error("el suyo");
  await assert.rejects(antesDe(tope, Promise.reject(suyo)), suyo);
  // Una consulta de Supabase no es una promesa: empieza cuando alguien la espera.
  let empezo = 0;
  const consulta: PromiseLike<string> = { then: (dar, negar) => { empezo += 1; return Promise.resolve("fila").then(dar, negar); } };
  assert.equal(await antesDe(tope, consulta), "fila");
  assert.equal(empezo, 1);
});

test("al cumplirse el tope deja de esperar, y lo que llegue después ya no cuenta", { timeout: 10_000 }, async () => {
  const { antesDe } = await cargar();
  const corte = new AbortController();
  const colgada = antesDe(corte.signal, nunca());
  corte.abort(SE_ACABO);
  await assert.rejects(colgada, SE_ACABO);
  await assert.rejects(antesDe(corte.signal, nunca()), SE_ACABO, "ya se había cumplido");

  // Que falle tarde no tumba el proceso: nadie más la está esperando.
  let fallar: (error: Error) => void = () => {};
  const otro = new AbortController();
  const tardia = antesDe(otro.signal, new Promise((_, negar) => { fallar = negar; }));
  otro.abort(SE_ACABO);
  await assert.rejects(tardia, SE_ACABO);
  fallar(new Error("tarde"));
  await new Promise((listo) => setImmediate(listo));
});

test("el fetch con tope lleva lo mismo que se le pide, y lo corta lo primero que se cumpla", async () => {
  const { fetchHasta } = await cargar();
  const pedidas: Array<{ direccion: unknown; opciones: RequestInit }> = [];
  const hacerFetch: typeof fetch = async (direccion, opciones) => { pedidas.push({ direccion, opciones: opciones! }); return new Response("ok"); };

  for (const corta of ["el tope", "el suyo"]) {
    const [tope, suyo] = [new AbortController(), new AbortController()];
    pedidas.length = 0;
    const respuesta = await fetchHasta(tope.signal, hacerFetch)("https://graph.test/x", { method: "POST", body: "{}", cache: "no-store", signal: suyo.signal });
    assert.equal(await respuesta.text(), "ok");
    const [{ direccion, opciones: { signal, ...lo } }] = pedidas as [(typeof pedidas)[number]];
    assert.deepEqual([direccion, lo], ["https://graph.test/x", { method: "POST", body: "{}", cache: "no-store" }]);
    assert.equal(signal!.aborted, false);
    (corta === "el tope" ? tope : suyo).abort(SE_ACABO);
    assert.deepEqual([signal!.aborted, signal!.reason], [true, SE_ACABO], corta);
  }

  const tope = new AbortController();
  pedidas.length = 0;
  await fetchHasta(tope.signal, hacerFetch)("https://graph.test/x");
  assert.equal(pedidas[0]!.opciones.signal, tope.signal, "sin uno propio, el tope");
});
