/**
 * Publicar con fotos. Las fotos se suben desde el navegador ANTES de llamar a la acción, así
 * que todo lo que la acción rechace después cuesta la subida: se quitan del almacén y el
 * siguiente intento las sube otra vez.
 *
 * Aquí el formulario real se envía con fotos pendientes y un almacén de mentira que anota
 * qué se sube y qué se quita. Lo que la acción hace con cada campo lo prueban
 * scripts/test-listing-actions.cjs y scripts/test-product-optional-actions.cjs.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

const CAMPOS = {
  titulo: "Pan de prueba", descripcion: "", tipo: "producto", color: "", ubicacion: "Zona de prueba",
  categories: JSON.stringify([{ slug: "comida", is_primary: true }]),
};
const VALORES = {
  id: "p1", titulo: "Pan de prueba", descripcion: "", precio: 25, tipo: "producto", tipo_entrega: "punto_encuentro",
  categories: [{ slug: "comida", is_primary: true }], ubicacion: "Zona de prueba", ubicacion_lat: 19.04, ubicacion_lng: -98.21,
  galeria_imagenes: [],
};

/** Las props de los elementos que traen esa prop: el recortador y el mapa no se exportan. */
function conProp(nodo: unknown, prop: string): Array<Record<string, unknown>> {
  if (Array.isArray(nodo)) return nodo.flatMap((hijo) => conProp(hijo, prop));
  if (typeof nodo !== "object" || nodo === null || !("props" in nodo)) return [];
  const props = (nodo as { props?: Record<string, unknown> }).props ?? {};
  return [...(prop in props ? [props] : []), ...conProp(props.children, prop)];
}

interface Opciones {
  mode?: "create" | "edit";
  /** Lo que la persona escribió, encima de CAMPOS. */
  campos?: Record<string, string>;
  /** Qué subida falla, contando desde 1. */
  fallaLaSubida?: number;
}

async function montar({ mode = "create", campos = {}, fallaLaSubida }: Opciones = {}) {
  const pintor = pintorDeCliente();
  const escrito: Record<string, string> = { ...CAMPOS, ...campos };
  const recibidos: FormData[] = [];
  const respuestas: Array<{ error: string } | undefined> = [];
  const subidas: string[] = [];
  const quitadas: string[] = [];
  const envios: unknown[] = [];
  let falla = fallaLaSubida;

  const accion = async (formData: FormData) => {
    recibidos.push(formData);
    return respuestas.shift();
  };
  const almacen = {
    upload: async (ruta: string) => {
      subidas.push(ruta);
      if (subidas.length === falla) return { error: { message: "Failed to fetch" } };
      return { error: null };
    },
    getPublicUrl: (ruta: string) => ({ data: { publicUrl: `https://proyecto.invalid/storage/v1/object/public/product-media/${ruta}` } }),
    remove: async (rutas: string[]) => {
      quitadas.push(...rutas);
      return { error: null };
    },
  };
  const { ProductForm } = await cargarReal<{ ProductForm: (props: object) => unknown }>("app/(marketplace)/vender/product-form.tsx", {
    stubs: {
      react: {
        ...pintor.react,
        startTransition: (envio: () => unknown) => { envios.push(envio()); },
        useId: () => "id",
        useSyncExternalStore: (_suscribir: unknown, leer: () => unknown) => leer(),
      },
      "next/dynamic": { default: () => () => null },
      "@/lib/supabase/client": { createClient: () => ({ storage: { from: () => almacen } }) },
      "./actions": { createProduct: accion, updateProductFull: (_id: string, formData: FormData) => accion(formData) },
    },
    aislarEntrada: {
      reales: [
        "@vicino/shared", "@/lib/accion-de-otra-version", "@/lib/geo/ubicacion-publica", "@/lib/geo/escritura-ubicacion",
        "@/lib/media/product-media-policy", "@/lib/utils", "@/lib/errores/traducir", "@/lib/next-navigation-error", "@/lib/storage/cache",
      ],
    },
    globales: {
      // Lo que new FormData(formulario) leería de los campos.
      FormData: class {
        constructor() {
          const datos = new FormData();
          for (const [nombre, valor] of Object.entries(escrito)) datos.set(nombre, valor);
          return datos;
        }
      },
      window: { location: { reload: () => {} } },
    },
  });
  const pintado = pintor.montar(ProductForm, { userId: "v1", mode, decimalesAproximada: 2, initialValues: VALORES });
  const enviar = () => {
    const [formulario] = buscarElementos(pintado.arbol(), "form");
    (formulario?.props?.onSubmit as (evento: object) => void)({ preventDefault: () => {}, currentTarget: null });
  };
  return {
    escrito, recibidos, respuestas, subidas, quitadas,
    /** Pasa una foto por el recortador, como al elegirla. */
    agregarFoto: (nombre: string) => {
      const [recortador] = conProp(pintado.arbol(), "onCropComplete");
      (recortador?.onCropComplete as (resultado: object) => void)({ type: "image", blob: new Blob([nombre], { type: "image/jpeg" }) });
    },
    yaNoFalla: () => { falla = undefined; },
    aviso: () => textoDe(conProp(pintado.arbol(), "role").find((props) => props.role === "alert")?.children).replace("⚠️", "").trim(),
    /** El botón de la cabecera se puede volver a tocar. */
    listo: () => pintado.botones().includes(mode === "edit" ? "Guardar" : "Publicar"),
    enviar: async () => {
      enviar();
      await Promise.all(envios.splice(0));
    },
    /** Dos toques seguidos, sin esperar al primero. */
    enviarDosVeces: async () => {
      enviar();
      enviar();
      await Promise.all(envios.splice(0));
    },
    galeria: (envio: number) => JSON.parse(String(recibidos[envio]?.get("galeria_imagenes"))) as string[],
  };
}

test("lo que la acción rechazaría por un campo se avisa antes de subir las fotos", async () => {
  const casos: Array<[Record<string, string>, RegExp]> = [
    // Pasa el minLength del campo, y la acción lo cuenta sin los espacios.
    [{ titulo: "  a  " }, /^Mínimo 3 caracteres$/],
    [{ categories: JSON.stringify([{ slug: "comida", is_primary: true }, { slug: "educacion", is_primary: false }]) }, /es una categoría de servicio/],
  ];
  for (const [campos, aviso] of casos) {
    const formulario = await montar({ campos });
    formulario.agregarFoto("uno");
    formulario.agregarFoto("dos");
    await formulario.enviar();
    assert.match(formulario.aviso(), aviso);
    assert.deepEqual([formulario.subidas.length, formulario.recibidos.length], [0, 0], `${JSON.stringify(campos)}: no se sube ni se envía nada`);
    assert.ok(formulario.listo(), "se puede corregir y volver a tocar Publicar");

    // Corregido, sale con sus dos fotos, subidas una sola vez.
    Object.assign(formulario.escrito, CAMPOS);
    await formulario.enviar();
    assert.equal(formulario.aviso(), "");
    assert.deepEqual([formulario.subidas.length, formulario.recibidos.length, formulario.galeria(0).length], [2, 1, 2]);
  }
});

test("al editar no se frena lo que la acción no revisa", async () => {
  // La acción de editar no cruza el tipo con las categorías ni toca un título vacío.
  const formulario = await montar({
    mode: "edit",
    campos: { titulo: "", categories: JSON.stringify([{ slug: "educacion", is_primary: true }]) },
  });
  formulario.agregarFoto("uno");
  await formulario.enviar();
  assert.deepEqual([formulario.aviso(), formulario.subidas.length, formulario.recibidos.length], ["", 1, 1]);

  // Lo que sí revisa, se avisa igual que al publicar.
  const conTituloCorto = await montar({ mode: "edit", campos: { titulo: " a " } });
  conTituloCorto.agregarFoto("uno");
  await conTituloCorto.enviar();
  assert.deepEqual([conTituloCorto.aviso(), conTituloCorto.subidas.length, conTituloCorto.recibidos.length], ["Mínimo 3 caracteres", 0, 0]);
});
