/**
 * El enlace y el QR que quien vende pone en Instagram, en un volante o donde sea: llevan el canal en la
 * dirección y nada más de quien los hizo.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import QRCode from "qrcode";
import { cargarReal } from "../pruebas/cargar-real";
import { CANALES, enlaceDeCanal, esCanal } from "./enlace-de-canal";

const SITIO = process.env.NEXT_PUBLIC_SITE_URL ?? "https://vicinomarket.com";
const RUTA = "/ropa/playera-de-algodon-a1b2";

test("cada canal da su enlace, con el canal en la dirección", () => {
  assert.deepEqual(CANALES.map(({ id }) => enlaceDeCanal(RUTA, id)), [
    `${SITIO}${RUTA}?utm_source=instagram`,
    `${SITIO}${RUTA}?utm_source=facebook`,
    `${SITIO}${RUTA}?utm_source=whatsapp`,
    `${SITIO}${RUTA}?utm_source=impreso`,
    `${SITIO}${RUTA}?utm_source=otro`,
  ]);
});

test("no se lleva lo que traía la dirección de quien vende, ni sale del sitio", () => {
  assert.equal(enlaceDeCanal(`${RUTA}?from=publication&preview=visitor#fotos`, "otro"), `${SITIO}${RUTA}?utm_source=otro`);
  assert.equal(new URL(enlaceDeCanal("//ajeno.com/ropa/x", "otro")).origin, new URL(SITIO).origin);
  assert.equal(new URL(enlaceDeCanal("https://ajeno.com/ropa/x", "otro")).origin, new URL(SITIO).origin);
});

test("un canal que no está en la lista no pasa", () => {
  assert.ok(esCanal("impreso"));
  for (const raro of [null, "", "Instagram", "toString", "x&y=1"]) assert.equal(esCanal(raro), false, String(raro));
});

type Ruta = { GET: (peticion: Request) => Promise<Response> };
const pedirQr = async (direccion: string, freno = true) => {
  const { GET } = await cargarReal<Ruta>("app/(marketplace)/[categoria]/[slug]/qr/route.ts", {
    stubs: {
      "@sentry/nextjs": { captureException: () => assert.fail("no debería reportar nada") },
      "@/lib/rate-limit": { enforce: async () => ({ ok: freno }), getClientIp: () => "ip-de-prueba", readHeavyRateLimit: {} },
    },
  });
  return GET(new Request(`https://vicino.test${direccion}`));
};

test("la imagen que abre la app dibuja el mismo enlace", async () => {
  const respuesta = await pedirQr(`${RUTA}/qr?canal=impreso`);
  assert.equal(respuesta.status, 200);
  assert.equal(respuesta.headers.get("content-type"), "image/png");
  assert.equal(respuesta.headers.get("content-disposition"), 'inline; filename="publicacion-vicino-impreso.png"');
  const esperado = await QRCode.toBuffer(enlaceDeCanal(RUTA, "impreso"), { margin: 2, width: 720, errorCorrectionLevel: "M" });
  assert.deepEqual(new Uint8Array(await respuesta.arrayBuffer()), new Uint8Array(esperado));
});

test("una dirección que no puede ser de una publicación, por larga, no se dibuja", async () => {
  assert.equal((await pedirQr(`/ropa/${"a".repeat(3000)}/qr?canal=impreso`)).status, 404);
});

test("sin un canal de la lista no dibuja nada, y tiene freno", async () => {
  assert.equal((await pedirQr(`${RUTA}/qr`)).status, 404);
  assert.equal((await pedirQr(`${RUTA}/qr?canal=https://ajeno.com`)).status, 404);
  assert.equal((await pedirQr(`${RUTA}/qr?canal=impreso`, false)).status, 429);
});
