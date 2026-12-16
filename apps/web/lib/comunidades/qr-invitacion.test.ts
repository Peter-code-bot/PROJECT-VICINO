import assert from "node:assert/strict";
import test from "node:test";
import { respuestaQrInvitacion } from "./qr-invitacion";

const TOKEN = "ab12".repeat(16);
const FIRMA_PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Ancho y alto del PNG, de su cabecera IHDR (bytes 16 a 23, big endian). */
function medidas(bytes: Uint8Array): { ancho: number; alto: number } {
  const vista = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { ancho: vista.getUint32(16), alto: vista.getUint32(20) };
}

test("qr: token valido da un PNG con sus cabeceras", async () => {
  // Tambien en mayusculas y con espacios: se normaliza igual que en la pagina.
  for (const crudo of [TOKEN, ` ${TOKEN.toUpperCase()} `]) {
    const res = await respuestaQrInvitacion(crudo);
    assert.equal(res.status, 200);
    assert.deepEqual(Object.fromEntries(res.headers), {
      "cache-control": "private, max-age=86400",
      "content-disposition": 'inline; filename="invitacion-vicino.png"',
      "content-type": "image/png",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex",
    });
    const bytes = new Uint8Array(await res.arrayBuffer());
    assert.deepEqual([...bytes.subarray(0, 8)], FIRMA_PNG);
    assert.deepEqual(medidas(bytes), { ancho: 720, alto: 720 });
  }
});

test("qr: token invalido da 404", async () => {
  const invalidos = ["", "abc", TOKEN.slice(1), `${TOKEN}a`, `${TOKEN.slice(1)}g`, `${TOKEN}%20`, `${TOKEN}/qr`];
  for (const crudo of invalidos) {
    const res = await respuestaQrInvitacion(crudo);
    assert.equal(res.status, 404, crudo);
    // Un 404 no se guarda un dia en el navegador ni se indexa.
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.equal(res.headers.get("x-robots-tag"), "noindex");
    assert.notEqual(res.headers.get("content-type"), "image/png");
    // La respuesta no repite lo que llego en la URL.
    const cuerpo = await res.text();
    if (crudo) assert.ok(!cuerpo.includes(crudo), crudo);
  }
});
