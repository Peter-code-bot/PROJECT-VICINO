/**
 * «Renta o inmueble», la tercera opción al publicar: quien renta un cuarto o vende una casa no tiene que
 * adivinar que cuenta como servicio. Por dentro es un servicio con Inmuebles de categoría principal.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createProductSchema } from "@vicino/shared";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

const GUARDADA = {
  id: "p1", titulo: "Cuarto amueblado", descripcion: "Con baño propio", precio: 3500, tipo: "servicio", tipo_entrega: "punto_encuentro",
  ubicacion: "Zona de prueba", ubicacion_lat: 19.04, ubicacion_lng: -98.21, galeria_imagenes: [],
  categories: [{ slug: "inmuebles", is_primary: true }],
};
const RENTA = "Renta o inmueble";

async function abrir(initialValues?: object, mode = "create") {
  const pintor = pintorDeCliente();
  const { ProductForm } = await cargarReal<{ ProductForm: (props: object) => unknown }>("app/(marketplace)/vender/product-form.tsx", {
    stubs: {
      react: { ...pintor.react, useId: () => "id", useSyncExternalStore: (_suscribir: unknown, leer: () => unknown) => leer() },
      "next/dynamic": { default: () => () => null },
      "./actions": {},
    },
    aislarEntrada: {
      reales: ["./renta-o-inmueble", "./use-respaldo", "@/lib/publicaciones/respaldo-de-publicar", "@vicino/shared", "@/lib/geo/ubicacion-publica", "@/lib/geo/escritura-ubicacion", "@/lib/media/product-media-policy", "@/lib/utils"],
    },
  });
  const pantalla = pintor.montar(ProductForm, { userId: "v1", mode, decimalesAproximada: 2, initialValues });
  const campo = (nombre: string) => ["input", "select", "textarea"].flatMap((tipo) => buscarElementos(pantalla.arbol(), tipo))
    .find(({ props }) => props?.name === nombre && (props.type !== "radio" || props.checked))?.props;
  const opciones = () => buscarElementos(pantalla.arbol(), "label").flatMap((etiqueta) => {
    const radio = buscarElementos(etiqueta, "input").find(({ props }) => props?.name === "tipo")?.props;
    return radio ? [{ nombre: textoDe(etiqueta), marcada: radio.checked === true, elegir: radio.onChange as () => void }] : [];
  });
  return {
    ...pantalla, campo, opciones,
    texto: () => textoDe(pantalla.arbol()),
    marcadas: () => opciones().filter(({ marcada }) => marcada).map(({ nombre }) => nombre),
    elegir: (nombre: string) => opciones().find((opcion) => opcion.nombre.startsWith(nombre))!.elegir(),
    entrega: () => campo("tipo_entrega")?.value ?? campo("tipo_entrega")?.defaultValue,
    elegidas: () => JSON.parse(String(campo("categories")?.value)) as { slug: string; is_primary: boolean }[],
    async agregar(categoria: string) {
      await pantalla.tocar(pantalla.botones().find((nombre) => /(una|otra) categoría$/.test(nombre))!);
      await pantalla.tocar(pantalla.botones().find((nombre) => nombre.startsWith(categoria))!);
    },
    cambiar: (nombre: string, value: string) => {
      const lista = buscarElementos(pantalla.arbol(), "select").find(({ props }) => props?.id === nombre);
      (lista?.props?.onChange as (evento: object) => void)({ target: { value } });
    },
  };
}

test("se ofrece junto a Producto y Servicio, y deja la publicación como servicio en Inmuebles", async () => {
  const pantalla = await abrir();
  assert.deepEqual(pantalla.opciones().map(({ nombre }) => nombre.slice(0, 16)), ["Producto físico", "Servicio local", RENTA]);
  assert.deepEqual(pantalla.marcadas(), ["Producto físico"]);
  pantalla.elegir(RENTA);
  assert.equal(pantalla.marcadas().length, 1);
  assert.match(pantalla.marcadas()[0]!, /^Renta o inmueble/);
  assert.equal(pantalla.campo("tipo")?.value, "servicio");
  assert.deepEqual(pantalla.elegidas(), [{ slug: "inmuebles", is_primary: true }]);
  const revision = createProductSchema.safeParse({
    titulo: "Cuarto amueblado", precio: 3500, tipo: pantalla.campo("tipo")?.value, categories: pantalla.elegidas(), tipo_entrega: pantalla.entrega(),
  });
  assert.equal(revision.success, true, "lo que sale del formulario pasa la revisión del servidor");
});

test("los textos hablan de rentar: qué, desde cuándo y qué incluye", async () => {
  const pantalla = await abrir();
  pantalla.elegir(RENTA);
  assert.match(String(pantalla.campo("titulo")?.placeholder), /cuarto/i);
  const descripcion = String(pantalla.campo("descripcion")?.placeholder);
  for (const pista of [/qué rentas/, /desde cuándo/, /qué incluye/]) assert.match(descripcion, pista);
  assert.match(pantalla.texto(), /Elige en el mapa dónde está/);
  // Nada de entregar un objeto ni de quien lo compra, tampoco sin precio a la vista.
  assert.doesNotMatch(pantalla.texto(), /entrega|comprador/i);
  pantalla.cambiar("modo_precio", "cotizacion");
  assert.match(pantalla.texto(), /No se mostrará precio/);
  assert.doesNotMatch(pantalla.texto(), /entrega|comprador/i);
});

test("un producto y un servicio dicen lo mismo de siempre", async () => {
  const pantalla = await abrir();
  assert.match(String(pantalla.campo("titulo")?.placeholder), /iPhone/);
  assert.match(pantalla.texto(), /El comprador puede proponer otro precio[\s\S]*Elige en el mapa dónde realizarás la entrega\.[\s\S]*Opciones de entrega/);
  assert.equal(pantalla.entrega(), "punto_encuentro");
  pantalla.elegir("Servicio local");
  assert.match(String(pantalla.campo("titulo")?.placeholder), /regularización/);
  assert.match(pantalla.texto(), /Los compradores podrán reservar horarios/);
  assert.match(String(pantalla.campo("descripcion")?.placeholder), /lo que incluye tu servicio/);
});

test("la entrega empieza en «Acordar por chat», y la que se elija no se pierde al cambiar de opción", async () => {
  const pantalla = await abrir();
  pantalla.elegir(RENTA);
  assert.equal(pantalla.entrega(), "acordar_chat");
  pantalla.elegir("Servicio local");
  assert.equal(pantalla.entrega(), "punto_encuentro");
  pantalla.cambiar("tipo_entrega", "en_linea");
  pantalla.elegir(RENTA);
  assert.equal(pantalla.entrega(), "en_linea");
  // En un producto esa ya no se ofrece: sale la primera, como al abrir.
  pantalla.elegir("Producto físico");
  assert.equal(pantalla.entrega(), "punto_encuentro");
});

for (const [opcion, tipo] of [["Servicio local", "servicio"], ["Producto físico", "producto"]] as const) {
  test(`al elegir después «${opcion}», Inmuebles se quita`, async () => {
    const pantalla = await abrir();
    pantalla.elegir(RENTA);
    pantalla.elegir(opcion);
    assert.deepEqual(pantalla.marcadas(), [opcion]);
    assert.equal(pantalla.campo("tipo")?.value, tipo);
    assert.deepEqual(pantalla.elegidas(), []);
  });
}

test("la categoría se puede cambiar: sin Inmuebles de principal vuelve a ser un servicio", async () => {
  const pantalla = await abrir();
  pantalla.elegir(RENTA);
  await pantalla.agregar("Eventos");
  assert.deepEqual(pantalla.elegidas(), [{ slug: "inmuebles", is_primary: true }, { slug: "eventos", is_primary: false }]);
  assert.match(pantalla.marcadas()[0]!, /^Renta o inmueble/);
  await pantalla.tocar("Quitar Inmuebles");
  assert.deepEqual(pantalla.elegidas(), [{ slug: "eventos", is_primary: true }]);
  assert.deepEqual(pantalla.marcadas(), ["Servicio local"]);
});

test("con tres categorías elegidas, Inmuebles entra de principal y siguen siendo tres", async () => {
  const pantalla = await abrir({
    ...GUARDADA, categories: [{ slug: "eventos", is_primary: true }, { slug: "transporte", is_primary: false }, { slug: "otros", is_primary: false }],
  });
  assert.deepEqual(pantalla.marcadas(), ["Servicio local"]);
  pantalla.elegir(RENTA);
  assert.deepEqual(pantalla.elegidas(), [
    { slug: "inmuebles", is_primary: true }, { slug: "eventos", is_primary: false }, { slug: "transporte", is_primary: false },
  ]);
});

test("la que ya estaba de secundaria pasa a principal sin repetirse", async () => {
  const pantalla = await abrir({ ...GUARDADA, categories: [{ slug: "eventos", is_primary: true }, { slug: "inmuebles", is_primary: false }] });
  assert.deepEqual(pantalla.marcadas(), ["Servicio local"], "un salón de eventos también puede salir en Inmuebles");
  pantalla.elegir(RENTA);
  assert.deepEqual(pantalla.elegidas(), [{ slug: "inmuebles", is_primary: true }, { slug: "eventos", is_primary: false }]);
});

test("llegar por el buscador de categorías también la deja marcada", async () => {
  const pantalla = await abrir();
  await pantalla.agregar("Joyería");
  await pantalla.tocar("Quitar Joyería");
  await pantalla.tocar(pantalla.botones().find((nombre) => /(una|otra) categoría$/.test(nombre))!);
  const buscador = buscarElementos(pantalla.arbol(), "input").find(({ props }) => props?.placeholder === "Buscar categoría...");
  (buscador?.props?.onChange as (evento: object) => void)({ target: { value: "rento cuarto" } });
  await pantalla.tocar(pantalla.botones().find((nombre) => nombre.startsWith("Inmuebles"))!);
  assert.match(pantalla.marcadas()[0]!, /^Renta o inmueble/);
});

test("al editar una publicación de Inmuebles sale marcada, con su entrega y sus categorías como estaban", async () => {
  const pantalla = await abrir(GUARDADA, "edit");
  assert.match(pantalla.texto(), /Renta o inmueble\s*No se puede cambiar después de publicar\./);
  assert.doesNotMatch(pantalla.texto(), /Servicio local/);
  assert.deepEqual([pantalla.campo("tipo")?.type, pantalla.campo("tipo")?.value], ["hidden", "servicio"]);
  assert.equal(pantalla.entrega(), "punto_encuentro");
  assert.deepEqual(pantalla.elegidas(), GUARDADA.categories);
});
