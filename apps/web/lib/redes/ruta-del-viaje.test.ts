/**
 * El cuerpo que reciben las rutas de conectar.vicinomarket.com: se lee hasta un tope y
 * nada más. Lo demás de esas rutas está en scripts/test-viaje-de-redes.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal } from "../pruebas/cargar-real";

const TOPE = 1_024;
const cargar = () => cargarReal<typeof import("./ruta-del-viaje")>("lib/redes/ruta-del-viaje.ts", { stubs: { "@/lib/rate-limit": {} } });

/** Una petición que manda su cuerpo en esos pedazos, y cuenta los que le pidieron. */
function conPedazos(pedazos: Iterator<Uint8Array>) {
  const visto = { pedidos: 0, cancelado: false };
  const body = new ReadableStream<Uint8Array>({
    pull(control) {
      visto.pedidos += 1;
      const { done, value } = pedazos.next();
      if (done) control.close();
      else control.enqueue(value);
    },
    cancel() { visto.cancelado = true; },
  });
  return { visto, peticion: new Request("https://conectar.vicinomarket.com/", { method: "POST", body, duplex: "half" } as RequestInit) };
}

test("un cuerpo que no acaba se corta sin juntarlo", async () => {
  const { cuerpoCorto } = await cargar();
  function* sinFin() { for (;;) yield new Uint8Array(TOPE / 2).fill(120); }
  const { visto, peticion } = conPedazos(sinFin());
  assert.equal(await cuerpoCorto(peticion), null);
  assert.ok(visto.pedidos <= 5, `leyó ${visto.pedidos} pedazos`);
  assert.equal(visto.cancelado, true);
});

test("hasta el tope se lee entero, también con un acento partido entre dos pedazos", async () => {
  const { cuerpoCorto } = await cargar();
  const cuerpo = `${"x".repeat(TOPE - 1)}ñ`;
  const bytes = new TextEncoder().encode(cuerpo);
  const { peticion } = conPedazos([bytes.slice(0, -1), bytes.slice(-1)].values());
  assert.equal(await cuerpoCorto(peticion), cuerpo);
  assert.equal(await cuerpoCorto(new Request("https://conectar.vicinomarket.com/", { method: "POST", body: `${cuerpo}x` })), null);
});

test("sin cuerpo, o si se corta a la mitad, no hay nada que leer", async () => {
  const { cuerpoCorto } = await cargar();
  assert.equal(await cuerpoCorto(new Request("https://conectar.vicinomarket.com/", { method: "POST" })), null);
  const { peticion } = conPedazos({ next: () => { throw new Error("se cortó"); } });
  assert.equal(await cuerpoCorto(peticion), null);
});
