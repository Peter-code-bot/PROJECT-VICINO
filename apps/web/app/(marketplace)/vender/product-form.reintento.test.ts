/**
 * Publicar con la red a medias. La petición sale, la publicación se guarda y la
 * respuesta no llega: el formulario queda listo para reenviar, y reenviar creaba
 * otra publicación igual.
 *
 * Aquí el formulario real se envía dos veces. Que la acción reconozca el id del
 * primer envío lo prueba scripts/test-product-optional-actions.cjs.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

const VALORES = {
  id: "p1", titulo: "Pan de prueba", descripcion: "", precio: 25, tipo: "producto", tipo_entrega: "punto_encuentro",
  categories: [{ slug: "comida", is_primary: true }], ubicacion: "Zona de prueba", ubicacion_lat: 19.04, ubicacion_lng: -98.21,
  galeria_imagenes: [],
};

/** El formulario montado, con una acción que no contesta: se corta la red en cuanto recibe el envío. */
async function montar(mode: "create" | "edit") {
  const pintor = pintorDeCliente();
  const recibidos: FormData[] = [];
  let envio: unknown;
  const sinRespuesta = async (formData: FormData) => {
    recibidos.push(formData);
    throw new TypeError("Failed to fetch");
  };
  const { ProductForm } = await cargarReal<{ ProductForm: (props: object) => unknown }>("app/(marketplace)/vender/product-form.tsx", {
    stubs: {
      react: {
        ...pintor.react,
        startTransition: (accion: () => unknown) => { envio = accion(); },
        useId: () => "id",
        useSyncExternalStore: (_suscribir: unknown, leer: () => unknown) => leer(),
      },
      "next/dynamic": { default: () => () => null },
      "@/lib/supabase/client": { createClient: () => ({ storage: { from: () => ({}) } }) },
      "./actions": { createProduct: sinRespuesta, updateProductFull: (_id: string, formData: FormData) => sinRespuesta(formData) },
    },
    aislarEntrada: {
      reales: ["@vicino/shared", "@/lib/geo/ubicacion-publica", "@/lib/geo/escritura-ubicacion", "@/lib/media/product-media-policy", "@/lib/utils"],
    },
    globales: { FormData: class { constructor() { return new FormData(); } } },
  });
  const pintado = pintor.montar(ProductForm, { userId: "v1", mode, decimalesAproximada: 2, initialValues: VALORES });
  return {
    recibidos,
    leer: () => textoDe(pintado.arbol()),
    enviar: async () => {
      const [formulario] = buscarElementos(pintado.arbol(), "form");
      (formulario?.props?.onSubmit as (evento: object) => void)({ preventDefault: () => {}, currentTarget: null });
      await envio;
    },
  };
}

test("si la respuesta se pierde, el aviso lo dice y el reintento manda el mismo id", async () => {
  const formulario = await montar("create");
  await formulario.enviar();
  assert.match(formulario.leer(), /No pudimos confirmar si se publicó\. Vuelve a tocar «Publicar»: no saldrá repetida\./);
  await formulario.enviar();
  const [primero, segundo] = formulario.recibidos.map((envio) => String(envio.get("publicacion_id")));
  assert.match(primero ?? "", /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.equal(segundo, primero);
});

test("otro formulario es otra publicación", async () => {
  const formularios = [await montar("create"), await montar("create")];
  for (const formulario of formularios) await formulario.enviar();
  assert.equal(new Set(formularios.map((formulario) => formulario.recibidos[0]?.get("publicacion_id"))).size, 2);
});

test("al editar, el aviso habla de guardar", async () => {
  const formulario = await montar("edit");
  await formulario.enviar();
  assert.match(formulario.leer(), /No pudimos confirmar si se guardó\. Vuelve a tocar «Guardar»\./);
});
