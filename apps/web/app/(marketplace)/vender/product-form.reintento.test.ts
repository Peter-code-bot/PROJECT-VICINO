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
  // Con una foto: sin ninguna, antes de publicar se pregunta.
  galeria_imagenes: ["https://proyecto.invalid/pan.jpg"],
};

const cortada = () => new TypeError("Failed to fetch");
/** Lo que lanza Next 16.4.6 cuando el servidor es de otra versión y ya no conoce la acción (409 con x-nextjs-action-not-found). */
const deOtraVersion = () =>
  Object.assign(new Error('Server Action "40995e31" was not found on the server.'), { name: "UnrecognizedActionError" });

/** El formulario montado, con una acción que no contesta: por defecto se corta la red en cuanto recibe el envío. */
async function montar(mode: "create" | "edit", fallos: Array<() => Error> = []) {
  const pintor = pintorDeCliente();
  const recibidos: FormData[] = [];
  let envio: unknown;
  let recargas = 0;
  const sinRespuesta = async (formData: FormData) => {
    recibidos.push(formData);
    throw (fallos[recibidos.length - 1] ?? cortada)();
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
      reales: ["./renta-o-inmueble", "./use-respaldo", "@/lib/publicaciones/respaldo-de-publicar", "@vicino/shared", "@/lib/accion-de-otra-version", "@/lib/auth/con-tope", "@/lib/geo/ubicacion-publica", "@/lib/geo/escritura-ubicacion", "@/lib/media/product-media-policy", "@/lib/utils"],
    },
    globales: {
      FormData: class { constructor() { return new FormData(); } },
      window: { location: { reload: () => { recargas += 1; } } },
    },
  });
  const pintado = pintor.montar(ProductForm, { userId: "v1", mode, decimalesAproximada: 2, initialValues: VALORES });
  return {
    recibidos,
    recargas: () => recargas,
    botones: () => pintado.botones(),
    tocar: (nombre: string) => pintado.tocar(nombre),
    leer: () => textoDe(pintado.arbol()),
    /** Con qué se manda el tipo: las opciones para elegir, o uno fijo. */
    tipos: () => buscarElementos(pintado.arbol(), "input").filter((campo) => campo.props?.name === "tipo").map((campo) => campo.props?.type),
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
  assert.equal(formulario.recibidos[0]?.get("expectedUserId"), "v1", "dice de quién es: en otra pestaña puede entrar otra cuenta");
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

test("si VICINO se actualizó, no pide repetir un envío que nunca va a salir: ofrece actualizar", async () => {
  const formulario = await montar("create", [deOtraVersion]);
  await formulario.enviar();
  assert.match(formulario.leer(), /VICINO se actualizó mientras llenabas el formulario y ya no se puede enviar\. Copia lo que escribiste, actualiza la página y vuelve a llenarlo\./);
  assert.doesNotMatch(formulario.leer(), /Vuelve a tocar/);
  await formulario.tocar("Actualizar");
  assert.equal(formulario.recargas(), 1);
});

test("si se perdió la respuesta, el tipo ya no se cambia: la publicación pudo quedar guardada con él", async () => {
  const formulario = await montar("create", [deOtraVersion, cortada]);
  assert.deepEqual(formulario.tipos(), ["radio", "radio", "radio"]);
  await formulario.enviar();
  assert.deepEqual(formulario.tipos(), ["radio", "radio", "radio"], "ese envío no llegó a correr: no hay nada guardado");
  await formulario.enviar();
  assert.deepEqual(formulario.tipos(), ["hidden"]);
  assert.match(formulario.leer(), /Producto físico\s*Puede que ya se haya publicado así, y después no se puede cambiar\. Para elegir otro, sal y vuelve a entrar a «Vender»; las fotos y la ubicación no se guardan\./);
});

test("si antes se perdió una respuesta, manda a revisar el perfil: esa pudo haber salido", async () => {
  const formulario = await montar("create", [cortada, deOtraVersion]);
  await formulario.enviar();
  assert.ok(!formulario.botones().includes("Actualizar"), "sin red, actualizar borraría lo escrito");
  await formulario.enviar();
  assert.match(formulario.leer(), /Copia lo que escribiste, actualiza la página y revisa en tu perfil si ya salió antes de volver a llenarlo\./);
  assert.ok(formulario.botones().includes("Actualizar"));
});

test("al editar con una versión anterior, avisa que los cambios no se guardaron", async () => {
  const formulario = await montar("edit", [deOtraVersion]);
  await formulario.enviar();
  assert.match(formulario.leer(), /VICINO se actualizó mientras editabas y estos cambios ya no se pueden guardar\. Copia lo que escribiste, actualiza la página y vuelve a hacerlos\./);
  assert.ok(formulario.botones().includes("Actualizar"));
});
