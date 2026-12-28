/**
 * Abrir «Editar publicación» (vender/[id]/editar). La prueba vive aqui porque
 * node --test lee las rutas como patrones, y dentro de [id] no la encuentra.
 *
 * Si fallaba una lectura, el formulario se abria igual, sin ese dato. Con las
 * categorias era peor: se abria con una sola y, al guardar, se quitaban las
 * demas. Y una publicacion propia que no se podia leer salia como inexistente.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";
import { versionDePublicacion } from "./version-de-publicacion";

const VENDEDOR = { id: "00000000-0000-4000-8000-0000000000b1" };
const PUBLICACION = "00000000-0000-4000-8000-0000000000c1";

const conError = (status: number, code: string): RespuestaFalsa =>
  ({ status, body: { code, message: `error sintetico ${code}`, details: null, hint: null } });
const FALLO = conError(500, "57014");
const SIN_FUNCION = conError(404, "PGRST202");

class NoExiste extends Error {}

const PRODUCTO: Fila = {
  id: PUBLICACION, titulo: "Pan de prueba", descripcion: "Sintetico", precio: 100, modo_precio: "precio",
  tipo: "producto", categoria: "comida", ubicacion: "Colonia Inventada", tipo_entrega: "punto_encuentro",
  estado: null, color: null, precio_negociable: false, allow_appointments: false, appointment_start_time: null,
  appointment_end_time: null, appointment_duration_minutes: null, imagen_principal: null, galeria_imagenes: [],
};
const CATEGORIAS: Fila[] = [
  { is_primary: true, categories: { slug: "comida" } },
  { is_primary: false, categories: { slug: "postres" } },
  { is_primary: false, categories: { slug: "regalos" } },
];

interface Escena {
  producto?: Fila[];
  errores?: Record<string, RespuestaFalsa>;
  ubicacion?: RespuestaFalsa;
  ubicacionAnterior?: RespuestaFalsa;
  unidad?: RespuestaFalsa;
}

/** Lo que recibe el formulario al abrirse. */
async function abrir({ producto = [PRODUCTO], errores, ubicacion, ubicacionAnterior, unidad }: Escena = {}) {
  const { cliente } = crearSupabaseFalso({
    usuario: VENDEDOR,
    tablas: { products_services: producto, product_categories: CATEGORIAS },
    errores,
    rpc: {
      ubicacion_de_mi_publicacion: () => ubicacion ?? { status: 200, body: { lat: 19.04, lng: -98.2, precision: "exacta", revision: 2 } },
      get_product_location: () => ubicacionAnterior ?? { status: 200, body: [{ lat: 19.05, lng: -98.21 }] },
      unidades_de_precio: () => unidad ?? { status: 200, body: [{ id: PUBLICACION, unidad_precio: "kilo" }] },
    },
  });
  const ProductForm = () => null;
  const { default: Pagina } = await cargarReal<{ default: (props: { params: Promise<{ id: string }> }) => Promise<unknown> }>(
    "app/(marketplace)/vender/[id]/editar/page.tsx",
    {
      stubs: {
        "@sentry/nextjs": sentryEspia(),
        "next/navigation": {
          redirect: () => assert.fail("no deberia redirigir"),
          notFound: () => { throw new NoExiste(); },
        },
        "@/lib/supabase/server": { createClient: async () => cliente },
        "../../product-form": { ProductForm },
      },
    },
  );
  const arbol = await Pagina({ params: Promise.resolve({ id: PUBLICACION }) });
  return buscarElementos(arbol, ProductForm)[0]?.props?.initialValues as Record<string, unknown> | undefined;
}

// Un Error de verdad: a Sentry, un objeto suelto le llega sin titulo.
const FALLO_DE_LECTURA = { name: "PostgrestError", code: "57014" };

test("abre con todas las categorias y la ubicacion guardada", async () => {
  const valores = await abrir();
  assert.deepEqual(valores?.categories, [
    { slug: "comida", is_primary: true },
    { slug: "postres", is_primary: false },
    { slug: "regalos", is_primary: false },
  ]);
  assert.deepEqual([valores?.ubicacion_lat, valores?.ubicacion_lng, valores?.ubicacion_precision], [19.04, -98.2, "exacta"]);
  // Para avisar al guardar si cambió mientras tanto.
  assert.equal(valores?.version, versionDePublicacion({ ...PRODUCTO, product_categories: CATEGORIAS } as unknown as Parameters<typeof versionDePublicacion>[0]));
});

test("si no se pueden leer las categorias, no abre con una sola", async () => {
  await assert.rejects(abrir({ errores: { product_categories: FALLO } }), FALLO_DE_LECTURA);
});

test("si no se puede leer la ubicacion, no abre con el mapa vacio", async () => {
  await assert.rejects(abrir({ ubicacion: FALLO }), FALLO_DE_LECTURA);
  await assert.rejects(abrir({ ubicacion: SIN_FUNCION, ubicacionAnterior: FALLO }), FALLO_DE_LECTURA);
  // Sin la funcion nueva en la base, se lee con la anterior.
  assert.equal((await abrir({ ubicacion: SIN_FUNCION }))?.ubicacion_lat, 19.05);
});

test("abre con la unidad del precio; si no se pudo saber, abre igual sin decir que no tiene", async () => {
  assert.equal((await abrir())?.unidad_precio, "kilo");
  assert.equal((await abrir({ unidad: { status: 200, body: [] } }))?.unidad_precio, null);
  // Con null el formulario la quitaria al guardar.
  for (const unidad of [SIN_FUNCION, FALLO]) assert.equal((await abrir({ unidad }))?.unidad_precio, undefined);
});

test("si no se puede leer la publicacion, no dice que no existe", async () => {
  await assert.rejects(abrir({ errores: { products_services: FALLO } }), FALLO_DE_LECTURA);
  await assert.rejects(abrir({ producto: [] }), NoExiste);
  // Un id que no es uuid en la direccion: eso si es una pagina que no existe.
  await assert.rejects(abrir({ errores: { products_services: conError(400, "22P02") } }), NoExiste);
});
