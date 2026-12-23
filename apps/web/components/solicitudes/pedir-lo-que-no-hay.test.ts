/** De «no hay publicaciones» a pedirlo: la hoja se abre sola, con lo escrito y su categoría ya puestos. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

const Hoja = () => null;

async function abrir(consulta: string, userId = "yo") {
  let busqueda = new URLSearchParams(consulta);
  const reemplazos: string[] = [];
  // Como el de Next: con su propio estado de vuelta (__NA) cambia la dirección, pero useSearchParams no se entera.
  const window = { history: { state: { __NA: true }, replaceState: (estado: { __NA?: boolean } | null, _: string, ruta: string) => {
    reemplazos.push(ruta);
    if (!estado?.__NA) busqueda = new URLSearchParams(ruta.split("?")[1]);
  } } };
  const pintor = pintorDeCliente();
  const { SolicitudesFeed } = await cargarReal<typeof import("./solicitudes-feed")>("components/solicitudes/solicitudes-feed.tsx", {
    stubs: {
      react: pintor.react,
      "next/navigation": { usePathname: () => "/", useSearchParams: () => busqueda, useRouter: () => ({}) },
      "@/components/layout/session-data-provider": { useSessionUI: (_: string, inicial: unknown) => [inicial, () => {}] },
      "./create-request-drawer": { CreateRequestDrawer: Hoja },
    },
    aislarEntrada: { reales: ["react/jsx-runtime", "@vicino/shared"] },
    globales: { window },
  });
  const pantalla = pintor.montar(SolicitudesFeed, { userLat: 19.05, userLng: -98.2, radiusMeters: 5000, userId } as Parameters<typeof SolicitudesFeed>[0]);
  return {
    reemplazos,
    hoja: () => buscarElementos(pantalla.arbol(), Hoja)[0]?.props as { tituloInicial?: string; onClose: () => void; onCreated: () => void } | undefined,
  };
}

test("llega con lo que se buscó", async () => {
  assert.equal((await abrir("feed=solicitudes&pedir=plomero")).hoja()?.tituloInicial, "plomero");
});

test("sin pedir nada no se abre sola", async () => {
  assert.equal((await abrir("feed=solicitudes")).hoja(), undefined);
});

for (const [que, cerrar] of [["cerrarla", "onClose"], ["publicar", "onCreated"]] as const) {
  test(`al ${que} se quita de la dirección: ni Atrás ni recargar la vuelven a abrir`, async () => {
    const pantalla = await abrir("feed=solicitudes&pedir=plomero&utm_source=x");
    pantalla.hoja()?.[cerrar]();
    assert.deepEqual(pantalla.reemplazos, ["/?feed=solicitudes&utm_source=x"]);
    assert.equal(pantalla.hoja(), undefined);
  });
}

async function abrirHoja(tituloInicial?: string) {
  const pintor = pintorDeCliente();
  // El primer estado que no es de la hoja: `mounted`, que un efecto pone en verdadero y aquí no corre.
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
  const arbol = pintor.montar(CreateRequestDrawer, { onClose: () => {}, onCreated: () => {}, tituloInicial }).arbol();
  return {
    titulo: buscarElementos(arbol, "input").find(({ props }) => props?.maxLength === 100)?.props?.value,
    categorias: buscarElementos(arbol, "button").map(({ props }) => String(props?.["aria-label"] ?? "")).filter((n) => n.startsWith("Quitar ")),
  };
}

test("la hoja sale con el título y la categoría de lo que se buscó", async () => {
  assert.deepEqual(await abrirHoja("plomero"), { titulo: "plomero", categorias: ["Quitar Servicios del Hogar"] });
});

test("si cae en varias categorías, o en ninguna, la elige la persona", async () => {
  assert.deepEqual((await abrirHoja("lonas")).categorias, []);
  assert.deepEqual((await abrirHoja("asdfgh")).categorias, []);
  assert.deepEqual(await abrirHoja(), { titulo: "", categorias: [] });
});
