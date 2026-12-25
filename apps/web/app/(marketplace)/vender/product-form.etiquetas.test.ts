/**
 * Cada lista del formulario de publicar tiene su nombre.
 *
 * Un lector de pantalla lee la etiqueta unida al campo. En «Opciones de entrega» y en
 * las tres del horario de citas la etiqueta estaba al lado, sin unir, y solo decía «lista».
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";
import { CATEGORIES } from "@vicino/shared";
import { iconoDeCategoria, ICONO_POR_DEFECTO } from "../../../lib/categories/icons";

const VALORES = {
  id: "p1", titulo: "Prueba", descripcion: "", precio: 25, tipo_entrega: "acordar_chat", ubicacion: "Zona de prueba",
  ubicacion_lat: 19.04, ubicacion_lng: -98.21, galeria_imagenes: [], categories: [{ slug: "eventos", is_primary: true }],
};

/** El campo -> la etiqueta unida a él, para cada lista a la vista. */
async function listasConEtiqueta(initialValues: object): Promise<Record<string, string | undefined>> {
  const pintor = pintorDeCliente();
  const { ProductForm } = await cargarReal<{ ProductForm: (props: object) => unknown }>("app/(marketplace)/vender/product-form.tsx", {
    stubs: {
      react: { ...pintor.react, useId: () => "id", useSyncExternalStore: (_suscribir: unknown, leer: () => unknown) => leer() },
      "next/dynamic": { default: () => () => null },
      "./actions": {},
    },
    aislarEntrada: {
      reales: ["./use-respaldo", "@/lib/publicaciones/respaldo-de-publicar", "@vicino/shared", "@/lib/geo/ubicacion-publica", "@/lib/geo/escritura-ubicacion", "@/lib/media/product-media-policy", "@/lib/utils"],
    },
  });
  const arbol = pintor.montar(ProductForm, { userId: "v1", mode: "create", decimalesAproximada: 2, initialValues }).arbol();
  const etiquetas = new Map(buscarElementos(arbol, "label").map((etiqueta) => [etiqueta.props?.htmlFor, textoDe(etiqueta).trim()]));
  return Object.fromEntries(buscarElementos(arbol, "select").map(({ props }) => [String(props?.name ?? props?.id), props?.id ? etiquetas.get(props.id) : undefined]));
}

test("en un servicio con citas", async () => {
  assert.deepEqual(await listasConEtiqueta({ ...VALORES, tipo: "servicio", allow_appointments: true }), {
    appointment_start_time: "Mis citas empiezan a las:",
    appointment_end_time: "Termino de atender a las:",
    appointment_duration_minutes: "Cada cita dura:",
    modo_precio: "¿Cómo manejas el precio?",
    tipo_entrega: "Opciones de entrega",
  });
});

test("en un producto", async () => {
  const listas = await listasConEtiqueta({ ...VALORES, tipo: "producto" });
  assert.equal(listas.tipo_entrega, "Opciones de entrega");
  assert.deepEqual(Object.entries(listas).filter(([, etiqueta]) => !etiqueta), []);
});

async function formularioCategorias(tipo: "producto" | "servicio", mode = "create", categories: { slug: string; is_primary: boolean }[] = []) {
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
  return pintor.montar(ProductForm, { userId: "v1", mode, initialValues: { ...VALORES, tipo, categories } });
}

test("cada categoría visible tiene su icono y está disponible en el tipo de publicación correspondiente", async () => {
  const otrosServiciosVisible = !CATEGORIES.find((c) => c.slug === "otros-servicios")!.hidden_in_form;
  for (const tipo of ["producto", "servicio"] as const) {
    const form = await formularioCategorias(tipo);
    await form.tocar("Selecciona una categoría");
    const botones = form.botones();
    for (const categoria of CATEGORIES) {
      const visible = !categoria.hidden_in_form && (categoria.type === tipo || (categoria.type === "otro" && (tipo === "producto" || !otrosServiciosVisible || categoria.slug !== "otros")));
      assert.equal(botones.includes(categoria.name + categoria.ejemplos), visible, categoria.slug);
      if (categoria.icon !== "MoreHorizontal") assert.notEqual(iconoDeCategoria(categoria.slug), ICONO_POR_DEFECTO, categoria.slug);
    }
  }
});

test("en Fase 1 Otros Productos sigue disponible en servicios y las 25 nuevas permanecen ocultas en el formulario", async () => {
  const seleccion = [{ slug: "otros", is_primary: true }];
  const nuevo = await formularioCategorias("producto", "create", seleccion);
  const radio = buscarPorProp(nuevo.arbol(), "value", "servicio").find((props) => props.name === "tipo");
  assert.ok(radio);
  (radio.onChange as () => void)();
  assert.equal(buscarPorProp(nuevo.arbol(), "name", "categories")[0]?.value, JSON.stringify(seleccion));
  await nuevo.tocar("Agregar otra categoría");
  assert.ok(!nuevo.botones().some((nombre) => nombre.startsWith("Otros Servicios")));
  assert.ok(!nuevo.botones().some((nombre) => nombre.startsWith("Cuidado de Personas")));
  assert.ok(!nuevo.botones().some((nombre) => nombre.startsWith("Flores")));
  await nuevo.tocar("Quitar Otros Productos");
  assert.ok(nuevo.botones().some((nombre) => nombre.startsWith("Otros Productos")));

  const historial = await formularioCategorias("servicio", "edit", seleccion);
  assert.equal(buscarPorProp(historial.arbol(), "name", "categories")[0]?.value, JSON.stringify(seleccion));
  await historial.tocar("Quitar Otros Productos");
  await historial.tocar("Selecciona una categoría");
  assert.ok(historial.botones().some((nombre) => nombre.startsWith("Otros Productos")));
});