/**
 * Volver a mandar una publicación que quizá ya salió, desde un formulario recuperado: ahí las fotos del primer
 * envío ya no están. La acción sigue por updateProductFull, que deja solo las fotos que recibe y borra las demás.
 * Quedan las que la persona acaba de poner; si no puso ninguna, las que ya estaban.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";

const UID = "00000000-0000-4000-8000-000000000001";
const PID = "00000000-0000-4000-8000-0000000000aa";
const foto = (n: number) => `https://proyecto.invalid/storage/v1/object/public/product-media/${UID}/${n}.jpg`;
const fotos = (cuantas: number, desde = 1) => Array.from({ length: cuantas }, (_, i) => foto(desde + i));

interface Guardada { galeria_imagenes: string[]; estatus: string; tipo?: string }

async function reintentar(guardada: Guardada | null, campos: Record<string, string>) {
  const escrituras: Record<string, unknown>[] = [];
  const borradas: string[] = [];
  const cliente = {
    auth: { getUser: async () => ({ data: { user: { id: UID } } }) },
    rpc: async () => ({ data: null, error: null }),
    from(tabla: string) {
      let operacion = "select";
      let sinEliminadas = false;
      const contestar = () => {
        if (tabla !== "products_services") return { data: [], error: null };
        if (operacion === "insert") return { data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "products_services_pkey"' } };
        const visible = guardada && !(sinEliminadas && guardada.estatus === "eliminado");
        return { data: visible ? { id: PID, slug: "pan-a1b2", categoria: "comida", tipo: "producto", ...guardada } : null, error: null };
      };
      const cadena = {
        select: () => cadena, eq: () => cadena, in: () => cadena,
        neq: () => { sinEliminadas = true; return cadena; },
        insert: () => { operacion = "insert"; return cadena; },
        delete: () => { operacion = "delete"; return cadena; },
        update: (valores: Record<string, unknown>) => { operacion = "update"; escrituras.push(valores); return cadena; },
        single: async () => contestar(), maybeSingle: async () => contestar(),
        then: (listo: (valor: unknown) => unknown) => Promise.resolve(contestar()).then(listo),
      };
      return cadena;
    },
  };
  const { createProduct } = await cargarReal<typeof import("./actions")>("app/(marketplace)/vender/actions.ts", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
      "@/lib/revalidate-session": { revalidatePath: async () => {} },
      "@/lib/media/cleanup": { cleanupRemovedMedia: async (_cliente: unknown, urls: string[]) => { borradas.push(...urls); } },
      // Lo que hay dentro de cada archivo lo prueba validate-product-gallery; aquí solo cuáles quedan.
      "@/lib/media/validate-product-gallery": {
        parseProductGallery: (texto: string | null) => JSON.parse(texto || "[]") as string[],
        validateProductGallery: async () => {},
      },
      "next/navigation": { redirect: (url: string) => { throw new Error(`redirect:${url}`); }, RedirectType: { replace: "replace" } },
      "@sentry/nextjs": sentryEspia(),
    },
  });
  const formData = new FormData();
  const todos = {
    titulo: "Pan de muerto", precio: "45.50", modo_precio: "precio", tipo: "producto", tipo_entrega: "punto_encuentro",
    categories: JSON.stringify([{ slug: "comida", is_primary: true }]), ubicacion_lat: "19.04", ubicacion_lng: "-98.21",
    estado: "", color: "", publicacion_id: PID, ...campos,
  };
  for (const [nombre, valor] of Object.entries(todos)) formData.set(nombre, valor);
  let fin: unknown;
  try { fin = await createProduct(formData); } catch (error) { fin = (error as Error).message; }
  return { fin, escrituras, borradas };
}

const AL_ANUNCIO = "redirect:/comida/pan-a1b2?from=publication&nueva=1";

test("sin fotos, las guardadas se quedan", async () => {
  const { fin, escrituras, borradas } = await reintentar({ galeria_imagenes: fotos(3), estatus: "disponible" }, { galeria_imagenes: "[]", recuperado: "1", precio_negociable: "false" });
  assert.equal(fin, AL_ANUNCIO);
  assert.deepEqual([escrituras[0]?.galeria_imagenes, escrituras[0]?.imagen_principal, borradas], [fotos(3), foto(1), []]);
  // Tampoco vuelven solos: vacíos o apagados no quiere decir que se hayan quitado.
  for (const campo of ["estado", "color", "precio_negociable"]) assert.ok(!(campo in escrituras[0]!), campo);
});

test("las citas de la que ya salió se quedan: en un formulario recuperado salen apagadas sin que nadie las quite", async () => {
  const CITAS = ["allow_appointments", "appointment_start_time", "appointment_end_time", "appointment_duration_minutes"];
  const servicio = { galeria_imagenes: [], estatus: "disponible", tipo: "servicio" };
  const campos = {
    tipo: "servicio", categories: JSON.stringify([{ slug: "servicios-hogar", is_primary: true }]), galeria_imagenes: "[]",
    allow_appointments: "false", appointment_start_time: "10:00", appointment_end_time: "18:00", appointment_duration_minutes: "30",
  };
  const recuperado = await reintentar(servicio, { ...campos, recuperado: "1" });
  assert.equal(recuperado.escrituras.length, 1, JSON.stringify(recuperado.fin));
  for (const campo of CITAS) assert.ok(!(campo in recuperado.escrituras[0]!), campo);
  const encendidas = await reintentar(servicio, { ...campos, recuperado: "1", allow_appointments: "true" });
  assert.deepEqual(CITAS.map((campo) => encendidas.escrituras[0]?.[campo]), [true, "10:00", "18:00", 30], "si las volvió a encender, valen las que puso");
  const apagadas = await reintentar(servicio, campos);
  assert.deepEqual(CITAS.map((campo) => apagadas.escrituras[0]?.[campo]), [false, null, null, null], "desde el mismo formulario, apagarlas sí las quita");
});

test("si volvió a poner sus fotos, quedan esas una sola vez: las mismas suben con otra dirección", async () => {
  const { fin, escrituras, borradas } = await reintentar(
    { galeria_imagenes: fotos(8), estatus: "disponible" },
    { galeria_imagenes: JSON.stringify(fotos(8, 20)), recuperado: "1", color: "Verde", precio_negociable: "true" },
  );
  assert.equal(fin, AL_ANUNCIO);
  assert.deepEqual([escrituras[0]?.galeria_imagenes, borradas], [fotos(8, 20), fotos(8)]);
  assert.deepEqual([escrituras[0]?.color, escrituras[0]?.precio_negociable], ["Verde", true]);
});

test("si ya la eliminó o no se pudo leer, no se escribe nada y se dice qué hacer", async () => {
  const eliminada = await reintentar({ galeria_imagenes: fotos(1), estatus: "eliminado" }, { galeria_imagenes: "[]", recuperado: "1" });
  assert.deepEqual(eliminada.fin, { error: "Esa publicación ya había salido y la eliminaste. Para publicarla otra vez, toca «Empezar de nuevo»." });
  const ilegible = await reintentar(null, { galeria_imagenes: "[]", recuperado: "1" });
  assert.deepEqual(ilegible.fin, { error: "No pudimos revisar si ya se había publicado. Inténtalo de nuevo." });
  assert.deepEqual([eliminada.escrituras, ilegible.escrituras], [[], []]);
});

test("desde el mismo formulario, que sí tiene sus fotos, quedan las que se ven ahí", async () => {
  const { escrituras, borradas } = await reintentar({ galeria_imagenes: fotos(2), estatus: "disponible" }, { galeria_imagenes: JSON.stringify([foto(2)]) });
  assert.deepEqual([escrituras[0]?.galeria_imagenes, escrituras[0]?.color, borradas], [[foto(2)], null, [foto(1)]]);
});

test("si ya había salido con otro tipo, dice cómo cambiarlo", async () => {
  const { fin, escrituras } = await reintentar({ galeria_imagenes: [], estatus: "disponible", tipo: "servicio" }, { galeria_imagenes: "[]" });
  assert.deepEqual(fin, { error: "Tu publicación ya salió como servicio y el tipo no se puede cambiar. Si la querías de otro tipo, elimínala en tu perfil y vuelve a entrar a «Vender»." });
  assert.deepEqual(escrituras, []);
});
