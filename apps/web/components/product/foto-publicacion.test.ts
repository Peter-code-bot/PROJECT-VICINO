/**
 * Una foto que ya no existe (404) dejaba la tarjeta con el icono de imagen
 * rota. Aqui se pinta cada tarjeta real, se hace fallar su foto y se comprueba
 * que ensena el mismo hueco que una publicacion sin foto.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarPorProp, cargarReal, type OpcionesCarga } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

const FOTO = "https://fotos.test/pozol.jpg";
const Imagen = () => null;
const Pasa = ({ children }: { children?: unknown }) => children;

interface Elemento {
  type: unknown;
  props: Record<string, unknown>;
}
const esElemento = (nodo: unknown): nodo is Elemento => typeof nodo === "object" && nodo !== null && "type" in nodo && "props" in nodo;
const esHoja = (tipo: { name: string }) => (tipo as unknown) === Imagen || tipo.name.startsWith("Vacio(");

/** El arbol con los componentes hijos ya pintados, salvo la imagen y los vacios. */
function expandir(nodo: unknown): unknown {
  if (Array.isArray(nodo)) return nodo.map(expandir);
  if (!esElemento(nodo)) return nodo;
  if (typeof nodo.type === "function" && !esHoja(nodo.type)) return expandir(nodo.type(nodo.props));
  return { ...nodo, props: { ...nodo.props, children: expandir(nodo.props.children) } };
}

function hay(nodo: unknown, icono: string): boolean {
  if (Array.isArray(nodo)) return nodo.some((hijo) => hay(hijo, icono));
  if (!esElemento(nodo)) return false;
  return (nodo.type as { name?: string }).name === `Vacio(${icono})` || hay(nodo.props.children, icono);
}

interface Tarjeta {
  archivo: string;
  exporta: string;
  props: (foto: string | null) => Record<string, unknown>;
  reales?: string[];
  stubs?: Record<string, object>;
  /** Se ve el hueco de «sin foto» de esta tarjeta. */
  hueco: (arbol: unknown) => boolean;
}

const producto = (imagen_principal: string | null) => ({
  id: "p1", titulo: "Pozol", slug: "pozol", categoria: "comida", imagen_principal, precio: 40, estatus: "disponible", ventas_count: 0,
});

const TARJETAS: Record<string, Tarjeta> = {
  "inicio, buscar y favoritos": {
    archivo: "components/product/product-card.tsx",
    exporta: "ProductCard",
    props: (imagen) => ({ ...producto(null), imagen, vendedor: { nombre: "Ana", trust_level: "nuevo" }, rating: 0, reviewsCount: 0 }),
    stubs: {
      "@/hooks/use-favorite": { useFavorite: () => ({ isFavorite: false, isPending: false, toggle: () => undefined }) },
      "@/hooks/use-visible-impression": { useVisibleImpression: () => undefined },
    },
    hueco: (arbol) => textoDe(arbol).includes("Sin imagen"),
  },
  "perfil y tienda": {
    archivo: "app/(marketplace)/perfil/profile-tabs.tsx",
    exporta: "ProfileProducts",
    props: (foto) => ({ products: [producto(foto)], isVendedor: false }),
    stubs: {
      "next/navigation": {
        useSearchParams: () => new URLSearchParams(), usePathname: () => "/vendedor/v1", useRouter: () => ({ replace: () => undefined }),
      },
      "@dnd-kit/core": { DndContext: Pasa, useSensor: () => null, useSensors: () => [] },
      "@dnd-kit/sortable": { SortableContext: Pasa, useSortable: () => ({ transform: null, isDragging: false }) },
      "@dnd-kit/utilities": { CSS: { Transform: { toString: () => undefined } } },
    },
    hueco: (arbol) => textoDe(arbol).includes("Pozol"),
  },
  "favorito en pausa": {
    archivo: "app/(marketplace)/favoritos/favorito-inactivo-card.tsx",
    exporta: "FavoritoInactivoCard",
    props: (imagen) => ({ productoId: "p1", titulo: "Pozol", imagen, motivo: "pausado" }),
    stubs: { "@/components/layout/favorites-provider": { useFavorites: () => ({ setFavorite: () => undefined }) } },
    hueco: (arbol) => textoDe(arbol).includes("No disponible"),
  },
  siguiendo: {
    archivo: "components/home/store-post.tsx",
    exporta: "StorePost",
    props: (foto) => ({
      id: "p1", href: "/comida/pozol", storeId: "v1", store: "Ana", letter: "A", tier: "nuevo", cat: "Comida", when: "hoy",
      title: "Pozol", price: 40, rating: 0, count: 0, imgUrl: foto ?? undefined, imgLabel: "Sin foto",
    }),
    hueco: (arbol) => textoDe(arbol).includes("Sin foto"),
  },
  mapa: {
    archivo: "components/map/publication-results-drawer.tsx",
    exporta: "PublicationResultsDrawer",
    props: (foto) => ({
      feature: { count: 1, precision: "aproximada" },
      data: { list_total: 1, list_seller_total: 1, listings: [{ ...producto(foto), creador_id: "v1", vendedor_nombre: "Ana" }] },
      pending: false, error: null,
    }),
    stubs: {
      "@radix-ui/react-dialog": { Root: Pasa, Portal: Pasa, Overlay: Pasa, Content: Pasa, Title: Pasa, Description: Pasa, Close: Pasa },
      "framer-motion": { AnimatePresence: Pasa, motion: { div: "div" }, useDragControls: () => ({ start: () => undefined }) },
      "@/hooks/use-prefers-reduced-motion": { usePrefersReducedMotion: () => true },
    },
    hueco: (arbol) => hay(arbol, "Store"),
  },
  "directorio de una comunidad": {
    archivo: "components/comunidades/directorio/comercio-tarjeta.tsx",
    exporta: "ComercioTarjeta",
    props: (imagen) => ({
      comercio: {
        userId: "v1", nombre: "Ana", foto: null, categoria: null,
        productos: [{ id: "p1", titulo: "Pozol", href: "/comida/pozol", imagen, precio: 40, modoPrecio: null }],
      },
    }),
    hueco: (arbol) => hay(arbol, "ImageOff"),
  },
  "la publicacion de una resena": {
    archivo: "components/shared/review-product-link.tsx",
    exporta: "ReviewProductLink",
    props: (foto) => ({ product: producto(foto) }),
    hueco: (arbol) => buscarPorProp(arbol, "aria-hidden", "true").length > 0,
  },
};

async function pintar({ archivo, exporta, reales = [], stubs }: Tarjeta, props: Record<string, unknown>) {
  const pintor = pintorDeCliente();
  const opciones: OpcionesCarga = {
    stubs: { react: { ...pintor.react, useCallback: (f: unknown) => f, useMemo: (f: () => unknown) => f() }, "next/image": { default: Imagen }, ...stubs },
    aislarEntrada: {
      reales: ["@vicino/shared", "@/lib/utils", "@/lib/video-thumbnail", "@/components/product/foto-publicacion", ...reales],
    },
  };
  const modulo = await cargarReal<Record<string, (p: unknown) => unknown>>(archivo, opciones);
  const Tarjeta = modulo[exporta];
  assert.ok(Tarjeta, `${archivo} ya no exporta ${exporta}`);
  return pintor.montar((p: Record<string, unknown>) => expandir(Tarjeta(p)), props);
}

const fotos = (arbol: unknown) => buscarPorProp(arbol, "src", FOTO);

for (const [donde, tarjeta] of Object.entries(TARJETAS)) {
  test(`${donde}: si la foto ya no existe se ve el hueco de «sin foto», no la imagen rota`, async () => {
    const sinFoto = await pintar(tarjeta, tarjeta.props(null));
    assert.ok(tarjeta.hueco(sinFoto.arbol()), "la prueba ya no reconoce el hueco");

    const conFoto = await pintar(tarjeta, tarjeta.props(FOTO));
    const [foto, ...otras] = fotos(conFoto.arbol());
    assert.ok(foto && otras.length === 0, "tiene que pintar su foto una vez");
    assert.equal(tarjeta.hueco(conFoto.arbol()), false, "con foto no hay hueco");

    assert.equal(typeof foto.onError, "function", "nadie se entera de que la foto fallo");
    (foto.onError as () => void)();
    assert.equal(fotos(conFoto.arbol()).length, 0, "sigue la imagen rota");
    assert.ok(tarjeta.hueco(conFoto.arbol()), "no ensena el hueco");
  });
}

test("la publicacion de una resena que ya no se ve: dice lo que se vendio, y si no se sabe, que no esta", async () => {
  const resena = TARJETAS["la publicacion de una resena"]!;
  assert.equal(textoDe((await pintar(resena, { product: null, titulo: "Pan de ayer" })).arbol()), "Pan de ayer");
  assert.equal(textoDe((await pintar(resena, { product: null })).arbol()), "Producto no disponible");
});

test("si despues cambian la foto, la nueva si se intenta", async () => {
  const pintor = pintorDeCliente();
  const { FotoPublicacion } = await cargarReal<{ FotoPublicacion: (p: unknown) => unknown }>("components/product/foto-publicacion.tsx", {
    stubs: { react: { ...pintor.react, useCallback: (f: unknown) => f }, "next/image": { default: Imagen } },
  });
  let src = FOTO;
  const pantalla = pintor.montar(() => FotoPublicacion({ src, alt: "Pozol", sizes: "33vw", priority: true, hueco: "sin foto" }), undefined);
  const [foto] = buscarPorProp(pantalla.arbol(), "src", FOTO);
  assert.deepEqual([foto?.alt, foto?.sizes, foto?.priority], ["Pozol", "33vw", true], "la foto pierde sus ajustes");
  (foto?.onError as () => void)();
  assert.equal(pantalla.arbol(), "sin foto");
  src = "https://fotos.test/nueva.jpg";
  assert.equal(buscarPorProp(pantalla.arbol(), "src", src).length, 1);
});
