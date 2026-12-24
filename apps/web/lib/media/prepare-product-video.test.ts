/**
 * Que pasa con un video cuando no se pudo convertir en el telefono
 * (prepare-product-video.ts) y tampoco hay conversion en el servidor.
 *
 * El modulo es el real. Se sustituyen el plugin nativo, la lectura del MP4 (tiene
 * sus propias pruebas en scripts/test-video-metadata.mjs) y las acciones del
 * servidor. En Node no hay `window`, asi que el codificador del navegador no entra.
 *
 * Y lo que esa subida y esa bajada dejan en la señal con la que se cancela, que es una sola
 * para todo el video.
 */
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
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

/** Un servidor que si convierte: recibe el original por partes y entrega el convertido en dos. */
function servidorQueConvierte(alPedir: () => void, alLeer: () => void): typeof fetch {
  let subido = 0;
  return async (_url, init) => {
    alPedir();
    if (init?.method === "POST") return new Response(null, { status: 201, headers: { location: "/storage/v1/upload/resumable/1" } });
    if (init?.method === "PATCH") {
      subido += (init.body as Blob).size;
      return new Response(null, { status: 204, headers: { "Upload-Offset": String(subido) } });
    }
    return new Response(new ReadableStream({
      start: (salida) => {
        salida.enqueue(new Uint8Array(1));
        init?.signal?.addEventListener("abort", () => salida.error(init.signal?.reason));
      },
      // Lo pide quien ya leyo lo primero, o sea cuando fetch ya contesto.
      pull: (salida) => {
        alLeer();
        if (init?.signal?.aborted) return;
        salida.enqueue(new Uint8Array(1));
        salida.close();
      },
    }, { highWaterMark: 0 }));
  };
}

async function convertir(archivo: File, senal: AbortSignal, red: typeof fetch): Promise<File> {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://base.invalid";
  const trabajo = { id: "1", path: "yo/1/source" };
  const { prepareProductVideo } = await cargarReal<Modulo>("lib/media/prepare-product-video.ts", {
    stubs: {
      "@/lib/supabase/client": { createClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) } }) },
      "./native-video": { compressNativeVideo: sinPluginNativo },
      "./video-metadata": { readProductVideoMetadata: cumple },
      "./video-processing-actions": {
        beginProductVideoProcessing: async () => ({ job: { ...trabajo, status: "uploading" } }),
        queueProductVideoProcessing: async () => ({}),
        getProductVideoProcessing: async () => ({ job: { ...trabajo, status: "ready", url: "https://base.invalid/listo.mp4" } }),
        cancelProductVideoProcessing: async () => ({}),
      },
    },
    globales: { fetch: red },
  });
  return prepareProductVideo(archivo, { signal: senal });
}

const colgados = (senal: AbortSignal): number => getEventListeners(senal, "abort").length;

test("cada petición de un video largo suelta la señal de cancelar cuando termina", async () => {
  const { signal } = new AbortController();
  const vistos: number[] = [];
  const mirar = (): void => { vistos.push(colgados(signal)); };
  const enTresPartes = video(2 * 6 * 1024 * 1024 + 1, "video/quicktime");
  assert.equal((await convertir(enTresPartes, signal, servidorQueConvierte(mirar, mirar))).size, 2);
  // Abrir la subida, sus tres partes, y la bajada al pedirla y mientras se lee.
  assert.deepEqual(vistos, [1, 1, 1, 1, 1, 1]);
  assert.equal(colgados(signal), 0);
});

test("cancelar con el convertido a medio leer corta la bajada", async () => {
  const control = new AbortController();
  await assert.rejects(convertir(video(1, "video/quicktime"), control.signal, servidorQueConvierte(() => {}, () => control.abort())), { name: "AbortError" });
  assert.equal(colgados(control.signal), 0);
});
