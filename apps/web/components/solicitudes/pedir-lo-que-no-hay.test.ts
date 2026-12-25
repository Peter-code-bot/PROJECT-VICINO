/** De «no hay publicaciones» a pedirlo: la hoja se abre sola, con lo escrito y su categoría ya puestos. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";
import type { BorradorDeSolicitud } from "./create-request-drawer";

const Hoja = () => null;

async function abrir(consulta: string, { userId = "yo", nextTarda = false } = {}) {
  let busqueda = new URLSearchParams(consulta);
  const reemplazos: string[] = [];
  // Como el de Next: con su propio estado de vuelta (__NA) cambia la dirección, pero useSearchParams no se entera.
  const window = { history: { state: { __NA: true }, replaceState: (estado: { __NA?: boolean } | null, _: string, ruta: string) => {
    reemplazos.push(ruta);
    if (!estado?.__NA && !nextTarda) busqueda = new URLSearchParams(ruta.split("?")[1]);
  } } };
  const pintor = pintorDeCliente();
  const { SolicitudesFeed } = await cargarReal<typeof import("./solicitudes-feed")>("components/solicitudes/solicitudes-feed.tsx", {
    stubs: {
      react: pintor.react,
      "next/navigation": { usePathname: () => "/", useSearchParams: () => busqueda, useRouter: () => ({}) },
      "@/components/layout/session-data-provider": { useSessionUI: (_: string, inicial: unknown) => [inicial, () => {}] },
      "./create-request-drawer": { CreateRequestDrawer: Hoja },
    },
    aislarEntrada: { reales: ["react/jsx-runtime", "@vicino/shared", "@/lib/cortar-texto"] },
    globales: { window },
  });
  const props = { userLat: 19.05, userLng: -98.2, radiusMeters: 5000, userId } as Parameters<typeof SolicitudesFeed>[0];
  const pantalla = pintor.montar(SolicitudesFeed, props);
  type PropsDeLaHoja = { tituloInicial?: string; borrador: BorradorDeSolicitud | null; onClose: (escrito?: BorradorDeSolicitud | null) => void; onCreated: () => void };
  return {
    reemplazos,
    llegar: (otra: string) => { busqueda = new URLSearchParams(otra); },
    /** Entra otra cuenta sin que se recargue la página. */
    cambiarDeCuenta: (otra: string) => { props.userId = otra; },
    abrirla: () => (buscarPorProp(pantalla.arbol(), "aria-label", "Crear solicitud")[0]!.onClick as () => void)(),
    hoja: () => buscarElementos(pantalla.arbol(), Hoja)[0]?.props as PropsDeLaHoja | undefined,
  };
}

test("llega con lo que se buscó", async () => {
  assert.equal((await abrir("feed=solicitudes&pedir=plomero")).hoja()?.tituloInicial, "plomero");
});

test("sin pedir nada, o sin cuenta, no se abre sola", async () => {
  assert.equal((await abrir("feed=solicitudes")).hoja(), undefined);
  assert.equal((await abrir("feed=solicitudes&pedir=plomero", { userId: "" })).hoja(), undefined);
});

test("se va en el acto, aunque Next todavía no se entere de la dirección nueva", async () => {
  const pantalla = await abrir("feed=solicitudes&pedir=plomero", { nextTarda: true });
  pantalla.hoja()?.onClose();
  assert.equal(pantalla.hoja(), undefined);
});

test("si después se vuelve a pedir lo mismo, se abre otra vez", async () => {
  const pantalla = await abrir("feed=solicitudes&pedir=plomero");
  pantalla.hoja()?.onClose();
  assert.equal(pantalla.hoja(), undefined);
  pantalla.llegar("feed=solicitudes&pedir=plomero");
  assert.equal(pantalla.hoja()?.tituloInicial, "plomero");
});

test("lo que no cabe en el título se corta sin partir un dibujo", async () => {
  const titulo = (await abrir(`feed=solicitudes&pedir=${"😀".repeat(80)}`)).hoja()?.tituloInicial ?? "";
  assert.equal(titulo, "😀".repeat(50));
});

for (const [que, cerrar] of [["cerrarla", "onClose"], ["publicar", "onCreated"]] as const) {
  test(`al ${que} se quita de la dirección: ni Atrás ni recargar la vuelven a abrir`, async () => {
    const pantalla = await abrir("feed=solicitudes&pedir=plomero&utm_source=x");
    pantalla.hoja()?.[cerrar]();
    assert.deepEqual(pantalla.reemplazos, ["/?feed=solicitudes&utm_source=x"]);
    assert.equal(pantalla.hoja(), undefined);
  });
}

const ESCRITO: BorradorDeSolicitud = {
  title: "Busco plomero", description: "Gotea el lavabo", budget: "300", expiryHours: 24, categories: [{ slug: "servicios-hogar", nombre: "Servicios del Hogar" }],
  imageFile: null, locationData: { lat: 19.04, lng: -98.2, address: "Centro, Puebla" },
};

test("lo que quedó escrito al cerrarla sin publicar está ahí al volver a abrirla", async () => {
  const pantalla = await abrir("feed=solicitudes");
  pantalla.abrirla();
  assert.equal(pantalla.hoja()?.borrador, null);
  pantalla.hoja()?.onClose(ESCRITO);
  assert.equal(pantalla.hoja(), undefined);
  pantalla.abrirla();
  assert.equal(pantalla.hoja()?.borrador, ESCRITO);
  pantalla.hoja()?.onClose(null);
  pantalla.abrirla();
  assert.equal(pantalla.hoja()?.borrador, ESCRITO, "abrirla y cerrarla sin tocar nada no lo tira");
});

test("al publicarla se olvida, y nunca se le enseña a otra cuenta", async () => {
  const pantalla = await abrir("feed=solicitudes");
  pantalla.abrirla();
  pantalla.hoja()?.onClose(ESCRITO);
  pantalla.cambiarDeCuenta("otra");
  pantalla.abrirla();
  assert.equal(pantalla.hoja()?.borrador, null);
  pantalla.cambiarDeCuenta("yo");
  assert.equal(pantalla.hoja()?.borrador, ESCRITO);
  pantalla.hoja()?.onCreated();
  pantalla.abrirla();
  assert.equal(pantalla.hoja()?.borrador, null);
});

test("si después se pide otra cosa desde el buscador, sale lo que se buscó y no lo de antes", async () => {
  const pantalla = await abrir("feed=solicitudes&pedir=plomero");
  pantalla.hoja()?.onClose({ ...ESCRITO, title: "plomero" });
  pantalla.llegar("feed=solicitudes&pedir=lonas");
  assert.deepEqual([pantalla.hoja()?.tituloInicial, pantalla.hoja()?.borrador], ["lonas", null]);
  pantalla.hoja()?.onClose(null);
  pantalla.llegar("feed=solicitudes&pedir=plomero");
  assert.equal(pantalla.hoja()?.borrador?.description, "Gotea el lavabo", "pedir lo mismo sigue donde se quedó");
});

async function montarHoja(tituloInicial?: string, borrador?: BorradorDeSolicitud, onClose: (escrito: BorradorDeSolicitud | null) => void = () => {}) {
  const pintor = pintorDeCliente();
  // Lo que empieza en falso sale en verdadero: `mounted`, que pone un efecto y aquí no corre, y la lista de categorías abierta.
  const react = { ...pintor.react, useEffect: () => {}, useState: (inicial: unknown) => (pintor.react.useState as (v: unknown) => unknown[])(inicial === false ? true : inicial) };
  const { CreateRequestDrawer } = await cargarReal<typeof import("./create-request-drawer")>("components/solicitudes/create-request-drawer.tsx", {
    stubs: {
      react,
      "react-dom": { createPortal: (nodo: unknown) => nodo },
      "@/hooks/use-body-scroll-lock": { useBodyScrollLock: () => {} },
      "@/hooks/use-cerrar-con-escape": { useCerrarConEscape: () => {} },
    },
    aislarEntrada: { reales: ["react/jsx-runtime", "@vicino/shared", "@/lib/utils"] },
    globales: { document: { body: {} } },
  });
  return pintor.montar(CreateRequestDrawer, { onClose, onCreated: () => {}, tituloInicial, borrador });
}

/** Lo que se ve al abrirla. */
const campos = (arbol: unknown) => ({
  titulo: buscarElementos(arbol, "input").find(({ props }) => props?.maxLength === 100)?.props?.value,
  descripcion: buscarElementos(arbol, "textarea")[0]?.props?.value,
  presupuesto: buscarElementos(arbol, "input").find(({ props }) => props?.type === "number")?.props?.value,
  categorias: buscarElementos(arbol, "button").map(({ props }) => String(props?.["aria-label"] ?? "")).filter((n) => n.startsWith("Quitar ")),
  lugar: buscarPorProp(arbol, "initialAddress", "Centro, Puebla").map(({ initialLat, initialLng }) => [initialLat, initialLng]),
});

async function abrirHoja(tituloInicial?: string) {
  const arbol = (await montarHoja(tituloInicial)).arbol();
  return {
    titulo: buscarElementos(arbol, "input").find(({ props }) => props?.maxLength === 100)?.props?.value,
    categorias: buscarElementos(arbol, "button").map(({ props }) => String(props?.["aria-label"] ?? "")).filter((n) => n.startsWith("Quitar ")),
  };
}

test("la hoja sale con el título y la categoría de lo que se buscó", async () => {
  assert.deepEqual(await abrirHoja("plomero"), { titulo: "plomero", categorias: ["Quitar Servicios del Hogar"] });
});

test("con lo que quedó escrito, todo está como se dejó, también el lugar", async () => {
  assert.deepEqual(campos((await montarHoja(undefined, ESCRITO)).arbol()), {
    titulo: "Busco plomero", descripcion: "Gotea el lavabo", presupuesto: "300", categorias: ["Quitar Servicios del Hogar"], lugar: [[19.04, -98.2]],
  });
  assert.deepEqual(campos((await montarHoja()).arbol()).lugar, []);
});

test("con una publicación sin confirmar no hay borrador que guardar: al abrirla se retoma esa", async () => {
  // En este montaje `unresolved` sale en verdadero.
  const entregado: Array<BorradorDeSolicitud | null> = [];
  const hoja = await montarHoja(undefined, ESCRITO, (escrito) => entregado.push(escrito));
  const titulo = buscarElementos(hoja.arbol(), "input").find(({ props }) => props?.maxLength === 100);
  (titulo?.props?.onChange as (evento: object) => void)({ target: { value: "Otra cosa" } });
  await hoja.tocar("Cerrar");
  assert.deepEqual(entregado, [null]);
});

test("si cae en varias categorías, o en ninguna, la elige la persona", async () => {
  // «reparación» vive en Servicios del Hogar y Reparación de Tecnología.
  assert.deepEqual((await abrirHoja("reparación")).categorias, []);
  assert.deepEqual((await abrirHoja("asdfgh")).categorias, []);
  assert.deepEqual(await abrirHoja(), { titulo: "", categorias: [] });
});

test("lo que ahora tiene categoría propia se preselecciona", async () => {
  assert.deepEqual((await abrirHoja("lonas")).categorias, ["Quitar Impresión y Rotulación"]);
});

test("al buscar su categoría basta con decir qué es, como al publicar", async () => {
  const hoja = await montarHoja();
  const buscador = buscarElementos(hoja.arbol(), "input").find(({ props }) => props?.placeholder === "Buscar categoría...");
  (buscador?.props?.onChange as (evento: unknown) => void)({ target: { value: "plomero" } });
  const nombres = buscarElementos(hoja.arbol(), "span").filter(({ props }) => props?.className === "block text-sm").map(textoDe);
  assert.deepEqual(nombres, ["Servicios del Hogar"]);
});
