/**
 * El cuerpo que reciben las rutas de conectar.vicinomarket.com: se lee hasta un tope y
 * nada más. Lo demás de esas rutas está en scripts/test-viaje-de-redes.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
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

test("una ruta puede pedir otro tope, y no se lo cambia a las demás", async () => {
  const { cuerpoCorto } = await cargar();
  const con = (letras: number) => new Request("https://conectar.vicinomarket.com/", { method: "POST", body: "x".repeat(letras) });
  assert.equal((await cuerpoCorto(con(4_096), 4_096))?.length, 4_096);
  assert.equal(await cuerpoCorto(con(4_097), 4_096), null);
  assert.equal(await cuerpoCorto(con(TOPE + 1)), null);
});

test("lo que mandó la página se lee con su forma: ni a medias, ni con otra, ni más largo", async () => {
  const { leerCuerpo } = await cargar();
  const schema = z.object({ uno: z.string() });
  const leer = (body: string, tope?: number) => leerCuerpo(new Request("https://conectar.vicinomarket.com/", { method: "POST", body }), schema, tope);
  assert.deepEqual(await leer('{"uno":"a","otro":"b"}'), { uno: "a" }, "lo que sobra no pasa");
  for (const malo of ["", "{", "null", "[]", "7", '{"uno":7}', "{}", JSON.stringify({ uno: "x".repeat(TOPE) })]) assert.equal(await leer(malo), null, malo.slice(0, 20));
  assert.equal((await leer(JSON.stringify({ uno: "x".repeat(TOPE) }), 2 * TOPE))?.uno.length, TOPE);
});

test("sin cuerpo, o si se corta a la mitad, no hay nada que leer", async () => {
  const { cuerpoCorto } = await cargar();
  assert.equal(await cuerpoCorto(new Request("https://conectar.vicinomarket.com/", { method: "POST" })), null);
  const { peticion } = conPedazos({ next: () => { throw new Error("se cortó"); } });
  assert.equal(await cuerpoCorto(peticion), null);
});
