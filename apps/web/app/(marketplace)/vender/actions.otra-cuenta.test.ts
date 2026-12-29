/**
 * Con dos cuentas en el navegador: en otra pestaña entró otra y la persona se quedó en «Vender»
 * con lo que había escrito en la de antes. Eso no se publica en la que entró.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { OTRA_CUENTA } from "../../../lib/cuentas/otra-cuenta";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso } from "../../../lib/pruebas/supabase-falso";

const UID = "00000000-0000-4000-8000-000000000001";

/** Lo que contesta «Publicar» con la sesión de UID, y si llegó a escribir algo. */
async function publicar(deQuien: string | null) {
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: { id: UID }, tablas: { products_services: [], profiles: [{ es_vendedor: true }] } });
  const { createProduct } = await cargarReal<typeof import("./actions")>("app/(marketplace)/vender/actions.ts", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
      "@/lib/revalidate-session": { revalidatePath: async () => {} },
      "next/navigation": { redirect: (url: string) => { throw new Error(`redirect:${url}`); }, RedirectType: { replace: "replace" } },
      "@sentry/nextjs": sentryEspia(),
    },
  });
  const formData = new FormData();
  for (const [nombre, valor] of Object.entries({
    titulo: "Mesa de madera", precio: "900", modo_precio: "precio", tipo: "producto", tipo_entrega: "acordar_chat",
    categories: JSON.stringify([{ slug: "hogar", is_primary: true }]), ubicacion_lat: "19.04", ubicacion_lng: "-98.21",
    galeria_imagenes: "[]", publicacion_id: "00000000-0000-4000-8000-0000000000aa",
    ...(deQuien === null ? {} : { expectedUserId: deQuien }),
  })) formData.set(nombre, valor);
  const respuesta = await createProduct(formData).catch((fallo: Error) => fallo);
  return { respuesta, escribio: peticiones.some(({ metodo }) => metodo !== "GET") };
}

test("lo que se escribió en una cuenta no se publica en la otra", async () => {
  assert.deepEqual(await publicar("00000000-0000-4000-8000-000000000002"), { respuesta: { error: OTRA_CUENTA }, escribio: false });
});

test("en la cuenta que lo escribió sí se manda a guardar, y también desde una pestaña de la versión anterior, que no dice de quién es", async () => {
  for (const deQuien of [UID, null]) assert.equal((await publicar(deQuien)).escribio, true, String(deQuien));
});
