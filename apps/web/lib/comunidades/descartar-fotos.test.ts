import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";

const ACCION = "@/app/(marketplace)/comunidades/acciones-fotos";

async function probar(accion: (rutas: string[]) => Promise<void>, rutas: string[]) {
  const sentry = { ...sentryEspia(), getClient: () => ({}) };
  const { descartarFotosDeComunidad } = await cargarReal<typeof import("./descartar-fotos")>("lib/comunidades/descartar-fotos.ts", {
    stubs: { "@sentry/nextjs": sentry, [ACCION]: { descartarFotos: accion } },
  });
  await descartarFotosDeComunidad(rutas);
  return sentry.captureException.llamadas.length;
}

test("las quita el servidor; sin ninguna, no se le pide", async () => {
  const pedidas: string[][] = [];
  const accion = async (rutas: string[]) => { pedidas.push(rutas); };
  assert.equal(await probar(accion, ["a", "b"]), 0);
  assert.equal(await probar(accion, []), 0);
  assert.deepEqual(pedidas, [["a", "b"]]);
});

test("nunca lanza: sin red se calla, y lo demas se reporta", async () => {
  assert.equal(await probar(async () => { throw new TypeError("Failed to fetch"); }, ["a"]), 0);
  assert.equal(await probar(async () => { throw new Error("otra cosa"); }, ["a"]), 1);
});

test("si una foto no sube, las que ya habian subido se descartan y se propaga el fallo", async () => {
  const descartadas: string[][] = [];
  let subidas = 0;
  const { subirImagenesComunidad } = await cargarReal<typeof import("./media")>("lib/comunidades/media.ts", {
    stubs: { "@/lib/chat/attachments": { FIRMA_TTL_SEGUNDOS: 1, comprimirFoto: async () => ({ blob: new Blob(["y"]), w: 1, h: 1 }) } },
  });
  const supabase = { storage: { from: () => ({ upload: async () => ({ error: ++subidas > 1 ? new Error("no subio") : null }) }) } };
  const foto = () => new File(["x"], "foto.jpg", { type: "image/jpeg" });
  await assert.rejects(
    subirImagenesComunidad(supabase as never, "c", "u", [foto(), foto()], async (rutas) => { descartadas.push(rutas); }),
    /no subio/,
  );
  assert.equal(descartadas.length, 1);
  assert.match(String(descartadas[0]), /^c\/u\/[^,]+\.webp$/);
});
