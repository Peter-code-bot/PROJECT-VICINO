/**
 * Que pasa con un video cuando no se pudo convertir en el telefono
 * (prepare-product-video.ts) y tampoco hay conversion en el servidor.
 *
 * El modulo es el real. Se sustituyen el plugin nativo, la lectura del MP4 (tiene
 * sus propias pruebas en scripts/test-video-metadata.mjs) y las acciones del
 * servidor. En Node no hay `window`, asi que el codificador del navegador no entra.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../pruebas/cargar-real";

type Modulo = typeof import("./prepare-product-video");

const SIN_SERVIDOR = "La optimización de video aún no está disponible en esta versión de la app.";
const TOPE_DE_ENTREGA = 10 * 1024 * 1024;

const falloDelTelefono = async (): Promise<never> => {
  throw new Error("Video mayor a 200 MB");
};
const sinPluginNativo = async (): Promise<null> => null;
const cumple = async (): Promise<{ duration: number }> => ({ duration: 3 });
const noCumple = async (): Promise<never> => {
  throw new Error("El video debe durar hasta 10 segundos.");
};

interface Dobles {
  nativo: () => Promise<File | null>;
  metadatos: () => Promise<{ duration: number }>;
  /** Se cancela mientras el servidor contesta que no convierte. */
  cancelado?: boolean;
}

async function preparar(archivo: File, { nativo, metadatos, cancelado = false }: Dobles): Promise<{ salida: File; avances: number[] }> {
  const control = new AbortController();
  const beginProductVideoProcessing = async (): Promise<{ error: string }> => {
    if (cancelado) control.abort();
    return { error: SIN_SERVIDOR };
  };
  const { prepareProductVideo } = await cargarReal<Modulo>("lib/media/prepare-product-video.ts", {
    stubs: {
      "@/lib/supabase/client": { createClient: () => assert.fail("no hay nada que subir") },
      "./native-video": { compressNativeVideo: nativo },
      "./video-metadata": { readProductVideoMetadata: metadatos },
      "./video-processing-actions": { beginProductVideoProcessing },
    },
  });
  const avances: number[] = [];
  const salida = await prepareProductVideo(archivo, { signal: control.signal, onProgress: (avance) => avances.push(avance) });
  return { salida, avances };
}

const video = (bytes: number, tipo = "video/mp4"): File => new File([new Uint8Array(bytes)], "clip", { type: tipo });

test("si el telefono no pudo convertirlo, un MP4 chico que ya cumple se entrega tal cual", async () => {
  const original = video(2048);
  const { salida, avances } = await preparar(original, { nativo: falloDelTelefono, metadatos: cumple });
  assert.equal(salida, original);
  assert.equal(avances.at(-1), 1);
});

test("si el telefono no pudo convertirlo y el MP4 no cumple, la respuesta es la del servidor", async () => {
  await assert.rejects(preparar(video(2048), { nativo: falloDelTelefono, metadatos: noCumple }), { message: SIN_SERVIDOR });
});

test("sin un fallo previo, el motivo que se dice es el del propio MP4", async () => {
  await assert.rejects(preparar(video(2048), { nativo: sinPluginNativo, metadatos: noCumple }), /10 segundos/);
});

test("si se cancela mientras tanto, no se entrega nada", async () => {
  for (const nativo of [falloDelTelefono, sinPluginNativo]) {
    await assert.rejects(preparar(video(2048), { nativo, metadatos: cumple, cancelado: true }), { name: "AbortError" });
  }
});

test("un MOV o un MP4 de mas de 10 MB nunca se entregan sin convertir", async () => {
  for (const original of [video(2048, "video/quicktime"), video(TOPE_DE_ENTREGA + 1)]) {
    for (const nativo of [falloDelTelefono, sinPluginNativo]) {
      await assert.rejects(preparar(original, { nativo, metadatos: cumple }), { message: SIN_SERVIDOR });
    }
  }
});
