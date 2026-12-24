/** Al editar, «Volver» no tira los cambios sin preguntar; y si no se cambió nada, no pregunta. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../../lib/pruebas/pintar-cliente";

const GUARDADA = {
  id: "p1", titulo: "Pan de muerto", descripcion: "Recién\nhorneado", tipo: "producto", precio: 45.5, modo_precio: "precio", unidad_precio: "kilo",
  estado: "bueno", color: "Azul", precio_negociable: false, tipo_entrega: "entrega_domicilio", categories: [{ slug: "comida", is_primary: true }],
  ubicacion: "La Paz, Puebla", ubicacion_lat: 19.03, ubicacion_lng: -98.23, ubicacion_precision: "aproximada", allow_appointments: true,
  appointment_start_time: "10:00:00", appointment_end_time: "14:00:00", appointment_duration_minutes: 30, appointment_days: [1, 2],
  galeria_imagenes: ["https://x.invalid/a.jpg"],
};

async function abrir(mode: "create" | "edit" = "edit", distinto: object = {}) {
  const pintor = pintorDeCliente();
  let alSalirPorOtroLado: () => boolean = () => assert.fail("no pregunta al salir por otro lado");
  const push = espia<[string]>();
  const { ProductForm } = await cargarReal<{ ProductForm: (props: object) => unknown }>("app/(marketplace)/vender/product-form.tsx", {
    stubs: {
      react: { ...pintor.react, useId: () => "id", useSyncExternalStore: (_suscribir: unknown, leer: () => unknown) => leer() },
      "next/dynamic": { default: () => () => null },
      "next/navigation": { useRouter: () => ({ push }) },
      "./actions": {},
      "@/hooks/use-salir-sin-guardar": { useSalirSinGuardar: (hay: () => boolean) => { alSalirPorOtroLado = hay; return null; } },
      "@/lib/navigation/retorno-vender": { resolverDestinoRetornoVender: () => ({ destino: "/perfil" }), obtenerOrigenVender: () => null, limpiarOrigenVender: () => {}, esEntradaDirectaVender: () => false },
    },
    aislarEntrada: {
      reales: ["./por-que-se-cobra", "./renta-o-inmueble", "./use-respaldo", "@/lib/publicaciones/respaldo-de-publicar", "@vicino/shared", "@/lib/geo/ubicacion-publica", "@/lib/geo/escritura-ubicacion", "@/lib/media/product-media-policy", "@/lib/utils"],
    },
    globales: { window: { location: { search: "", origin: "https://x.invalid", href: "https://x.invalid/vender" }, history: { length: 2, state: null } }, document: { referrer: "" } },
  });
  const pantalla = pintor.montar(ProductForm, { userId: "v1", mode, initialValues: mode === "edit" ? { ...GUARDADA, ...distinto } : undefined });
  // Los campos sin controlar, como en la página: el navegador escribe los saltos de línea a su modo.
  const textos: Record<string, { value: string; defaultValue: string }> = {
    titulo: { value: "Pan de muerto", defaultValue: "Pan de muerto" },
    descripcion: { value: "Recién\nhorneado", defaultValue: "Recién\r\nhorneado" },
    precio: { value: "45.5", defaultValue: "45.5" },
  };
  (buscarElementos(pantalla.arbol(), "form")[0]!.props!.ref as { current: unknown }).current = { elements: { namedItem: (nombre: string) => textos[nombre] } };
  /** La pregunta, que es la misma ventana de los demás formularios. */
  const pregunta = () => {
    const [ventana] = conProp(pantalla.arbol(), "titulo").filter(({ titulo }) => titulo === "¿Salir sin guardar?");
    assert.ok(ventana, "no hay pregunta que pintar");
    return ventana;
  };
  return {
    textos, push,
    /** Lo que se consulta con el «atrás» de Android, un enlace o al cerrar la pestaña. */
    preguntaria: () => { pantalla.arbol(); return alSalirPorOtroLado(); },
    volver: () => (buscarPorProp(pantalla.arbol(), "data-testid", "volver-vender-btn")[0]!.onClick as () => void)(),
    pregunta: () => pregunta().open,
    seguirEditando: () => { assert.equal(pregunta().cancelar, "Seguir editando"); (pregunta().onClose as () => void)(); },
    salirSinGuardar: () => { assert.equal(pregunta().confirmar, "Salir sin guardar"); (pregunta().onConfirmar as () => void)(); },
    elegir: (id: string, value: string) => (buscarElementos(pantalla.arbol(), "select").find(({ props }) => props?.id === id)!.props!.onChange as (evento: object) => void)({ target: { value } }),
    quitarFoto: () => (conProp(pantalla.arbol(), "onRemove")[0]!.onRemove as () => void)(),
  };
}

function conProp(nodo: unknown, prop: string): Array<Record<string, unknown>> {
  if (Array.isArray(nodo)) return nodo.flatMap((hijo) => conProp(hijo, prop));
  const props = (nodo as { props?: Record<string, unknown> } | null)?.props;
  return props ? [...(prop in props ? [props] : []), ...conProp(props.children, prop)] : [];
}

test("sin cambios, Volver sale sin preguntar", async () => {
  const pantalla = await abrir();
  pantalla.volver();
  assert.deepEqual([pantalla.pregunta(), pantalla.push.llamadas.length], [false, 1]);
});

for (const [caso, cambiar, distinto] of [
  ["el título", ({ textos }) => { textos.titulo!.value = "Pan de elote"; }],
  ["la descripción", ({ textos }) => { textos.descripcion!.value = ""; }],
  ["el precio", ({ textos }) => { textos.precio!.value = "50"; }],
  ["el estado", ({ elegir }) => elegir("estado", "nuevo")],
  ["por qué se cobra", ({ elegir }) => elegir("unidad_precio", "pieza")],
  ["el horario de citas", ({ elegir }) => elegir("appointment_end_time", "15:00"), { tipo: "servicio" }],
  ["las fotos", ({ quitarFoto }) => quitarFoto()],
] as Array<[string, (pantalla: Awaited<ReturnType<typeof abrir>>) => void, object?]>) {
  test(`si cambió ${caso}, Volver pregunta antes de salir`, async () => {
    const pantalla = await abrir("edit", distinto);
    assert.equal(pantalla.preguntaria(), false);
    cambiar(pantalla);
    assert.equal(pantalla.preguntaria(), true);
    pantalla.volver();
    assert.deepEqual([pantalla.pregunta(), pantalla.push.llamadas.length], [true, 0]);
    pantalla.seguirEditando();
    assert.deepEqual([pantalla.pregunta(), pantalla.push.llamadas.length], [false, 0]);
    pantalla.volver();
    pantalla.salirSinGuardar();
    assert.deepEqual([pantalla.pregunta(), pantalla.push.llamadas.length], [false, 1]);
  });
}

test("si se dejó como estaba, ya no pregunta", async () => {
  const pantalla = await abrir();
  pantalla.elegir("estado", "nuevo");
  pantalla.elegir("estado", "bueno");
  pantalla.volver();
  assert.deepEqual([pantalla.pregunta(), pantalla.push.llamadas.length], [false, 1]);
});

test("al publicar no pregunta: lo escrito queda en su respaldo", async () => {
  const pantalla = await abrir("create");
  pantalla.elegir("estado", "nuevo");
  assert.equal(pantalla.preguntaria(), false);
  pantalla.volver();
  assert.deepEqual([pantalla.pregunta(), pantalla.push.llamadas.length], [false, 1]);
});
