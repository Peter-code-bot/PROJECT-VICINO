/**
 * Después de publicar o guardar, la galería se copia a media_assets de una vez (copiar_galeria_de_publicacion). La copia no
 * decide nada de lo que se ve: si falla, lo guardado sigue guardado y queda apuntado.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";

const UID = "00000000-0000-4000-8000-000000000001";
const PID = "00000000-0000-4000-8000-0000000000aa";
const DE = (nombre: string) => `https://proyecto.invalid/storage/v1/object/public/product-media/${UID}/${nombre}`;
const FOTOS = [DE("pan.webp"), DE("toma.mp4")];
const SIN_FUNCION = { code: "PGRST202", message: "Could not find the function public.copiar_galeria_de_publicacion in the schema cache" };
const CORTADA = { code: "", message: "TypeError: fetch failed" };

async function guardar(accion: "publicar" | "guardar", rpc: { code: string; message: string } | null = null) {
  const tabla: Array<[string, unknown?]> = [];
  const pedidas: unknown[] = [];
  const sentry = sentryEspia();
  const fila = { id: PID, slug: "pan-a1b2", categoria: "comida", tipo: "producto", estatus: "disponible", galeria_imagenes: FOTOS, updated_at: null };
  const desde = (nombre: string) => {
    const anotar = (cual: string, valores?: unknown) => {
      if (nombre === "media_assets") tabla.push(valores === undefined ? [cual] : [cual, valores]);
      return cadena;
    };
    const contestar = () => ({ data: nombre === "products_services" ? fila : null, error: null });
    const cadena = {
      select: () => cadena, eq: () => cadena, neq: () => cadena, in: () => cadena,
      insert: (valores: unknown) => anotar("escribir", valores), update: () => cadena, delete: () => anotar("quitar"),
      single: async () => contestar(), maybeSingle: async () => contestar(),
      then: (listo: (valor: unknown) => unknown) => Promise.resolve(contestar()).then(listo),
    };
    return cadena;
  };
  const cliente = {
    auth: { getUser: async () => ({ data: { user: { id: UID } } }) },
    from: desde,
    rpc: (nombre: string, argumentos?: unknown) => {
      if (nombre === "copiar_galeria_de_publicacion") pedidas.push(argumentos);
      const respuesta = Promise.resolve({ data: null, error: nombre === "copiar_galeria_de_publicacion" ? rpc : null });
      return Object.assign(respuesta, { abortSignal: () => respuesta });
    },
  };
  const acciones = await cargarReal<typeof import("./actions")>("app/(marketplace)/vender/actions.ts", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
      "@/lib/revalidate-session": { revalidatePath: async () => undefined },
      "@/lib/media/cleanup": { cleanupRemovedMedia: async () => undefined },
      "@/lib/media/validate-product-gallery": { parseProductGallery: () => FOTOS, validateProductGallery: async () => null },
      "next/server": { after: () => undefined },
      "next/navigation": { redirect: (url: string) => { throw new Error(`redirect:${url}`); }, RedirectType: { replace: "replace" } },
      "@sentry/nextjs": sentry,
    },
  });
  const formData = new FormData();
  for (const [nombre, valor] of Object.entries({
    titulo: "Pan de muerto", precio: "45.50", modo_precio: "precio", tipo: "producto", tipo_entrega: "punto_encuentro",
    categories: JSON.stringify([{ slug: "comida", is_primary: true }]), ubicacion_lat: "19.04", ubicacion_lng: "-98.21", estado: "", color: "",
    galeria_imagenes: JSON.stringify(FOTOS), termina_lo_que_falte: "1", ...(accion === "publicar" ? { publicacion_id: PID } : {}),
  })) formData.set(nombre, valor);
  let fin: unknown;
  try {
    fin = accion === "publicar" ? await acciones.createProduct(formData) : await acciones.updateProductFull(PID, formData);
  } catch (error) { fin = (error as Error).message; }
  return { fin, tabla, pedidas, avisos: sentry.captureException.llamadas.map(([, contexto]) => contexto) };
}

const ABRE = /^redirect:\/comida\/pan-a1b2/;

for (const accion of ["publicar", "guardar"] as const) {
  test(`al ${accion}, pide la copia una vez y no toca la tabla`, async () => {
    const { fin, tabla, pedidas, avisos } = await guardar(accion);
    assert.match(String(fin), ABRE);
    assert.deepEqual([pedidas, tabla, avisos], [[{ p_publicacion: PID }], [], []]);
  });

  test(`al ${accion}, si la base todavía no tiene la función, escribe la copia como antes`, async () => {
    const { fin, tabla, avisos } = await guardar(accion, SIN_FUNCION);
    assert.match(String(fin), ABRE);
    assert.deepEqual(tabla, [
      ...(accion === "guardar" ? [["quitar"]] : []),
      ["escribir", FOTOS.map((url, i) => ({ owner_type: "producto", owner_id: PID, type: i === 1 ? "video" : "image", url_original: url, order_index: i }))],
    ]);
    assert.deepEqual(avisos, []);
  });

  test(`al ${accion}, si la copia falla, lo guardado queda y se apunta sin tocar la tabla`, async () => {
    const { fin, tabla, avisos } = await guardar(accion, CORTADA);
    assert.match(String(fin), ABRE);
    assert.deepEqual([tabla, avisos], [[], [{
      tags: { action: "syncMediaAssets", step: "rpc", mode: accion === "publicar" ? "create" : "update" },
      contexts: { product: { id: PID }, supabase: { code: "" } },
    }]]);
  });
}
