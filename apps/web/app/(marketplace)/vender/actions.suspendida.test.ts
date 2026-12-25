/**
 * A quien tiene la cuenta suspendida, la base no le deja publicar, guardar, borrar ni cambiar la visibilidad: contesta el
 * mismo 42501 que cuando falta un permiso. Se le dice que es por su cuenta y a dónde escribir; a los demás, lo de siempre.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso } from "../../../lib/pruebas/supabase-falso";

const UID = "00000000-0000-4000-8000-000000000001";
const PID = "00000000-0000-4000-8000-0000000000aa";
const SUSPENDIDA = "Tu cuenta está suspendida. Escríbenos a admin@vicinomarket.com.";

/** Lo que se lee al intentar cada cosa cuando la base contesta ese código. */
async function intentar(accion: Accion, { suspendida, codigo = "42501" }: { suspendida: boolean; codigo?: string }) {
  const { cliente } = crearSupabaseFalso({
    usuario: { id: UID },
    tablas: {
      products_services: [{ id: PID, slug: "mesa-a1b2", categoria: "hogar", tipo: "producto", estatus: "disponible", galeria_imagenes: [] }],
      profiles: [{ es_vendedor: true, is_hidden: suspendida }],
    },
    alPedir: ({ recurso, metodo }) => recurso === "products_services" && metodo !== "GET"
      ? { status: 403, body: { code: codigo, message: 'new row violates row-level security policy for table "products_services"' } }
      : undefined,
  });
  const sentry = sentryEspia();
  const acciones = await cargarReal<typeof import("./actions")>("app/(marketplace)/vender/actions.ts", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
      "@/lib/revalidate-session": { revalidatePath: async () => {} },
      "next/navigation": { redirect: (url: string) => { throw new Error(`redirect:${url}`); }, RedirectType: { replace: "replace" } },
      "@sentry/nextjs": sentry,
    },
  });
  const formData = new FormData();
  for (const [nombre, valor] of Object.entries({
    titulo: "Mesa de madera", precio: "900", modo_precio: "precio", tipo: "producto", tipo_entrega: "acordar_chat",
    categories: JSON.stringify([{ slug: "hogar", is_primary: true }]), ubicacion_lat: "19.04", ubicacion_lng: "-98.21",
    galeria_imagenes: "[]", ...(accion === "publicar" ? { publicacion_id: PID } : {}),
  })) formData.set(nombre, valor);
  const respuesta = await {
    publicar: () => acciones.createProduct(formData),
    guardar: () => acciones.updateProductFull(PID, formData),
    borrar: () => acciones.deleteProduct(PID),
    mostrar: () => acciones.toggleProductStatus(PID, "disponible"),
  }[accion]();
  return respuesta?.error;
}

const DE_SIEMPRE = {
  publicar: "No se pudo publicar. Inténtalo de nuevo.",
  guardar: "No se pudo guardar por un problema de permisos. Ya lo estamos revisando.",
  borrar: "No se pudo eliminar la publicación. Intenta de nuevo.",
  mostrar: "No se pudo cambiar la visibilidad. Intenta de nuevo.",
} as const;
type Accion = keyof typeof DE_SIEMPRE;

for (const accion of Object.keys(DE_SIEMPRE) as Accion[]) {
  test(`al ${accion} con la cuenta suspendida se dice que es por eso y a dónde escribir`, async () => {
    assert.equal(await intentar(accion, { suspendida: true }), SUSPENDIDA);
  });

  test(`al ${accion} con la cuenta activa, un permiso que falta no se confunde con una suspensión`, async () => {
    assert.equal(await intentar(accion, { suspendida: false }), DE_SIEMPRE[accion]);
  });

  test(`al ${accion}, otro fallo tampoco se achaca a la cuenta`, async () => {
    const leido = await intentar(accion, { suspendida: true, codigo: "57014" });
    assert.ok(leido);
    assert.notEqual(leido, SUSPENDIDA);
  });
}
