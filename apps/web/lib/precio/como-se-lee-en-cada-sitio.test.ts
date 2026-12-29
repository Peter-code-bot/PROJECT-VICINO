/**
 * Por qué se cobra un precio se lee igual en todas partes: entero donde cabe («$6,000 por mes») y corto en las tarjetas
 * («$6,000/mes»). Sin unidad, cada sitio enseña su precio solo, como siempre.
 *
 * Se pinta cada componente real con lo que le llega de su página.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../pruebas/pintar-cliente";
import { crearSupabaseFalso } from "../pruebas/supabase-falso";

const Pasa = ({ children }: { children?: ReactNode }) => children;
const nada = () => undefined;

const PUBLICACION = {
  id: "p1", creador_id: "v1", titulo: "Cuarto amueblado", descripcion: null, precio: 6000, modo_precio: "precio", precio_negociable: false, categoria: "inmuebles",
  slug: "cuarto-amueblado", imagen_principal: null, galeria_imagenes: null, gallery_sizes: null, tipo: "servicio", estado: null, color: null, estatus: "disponible",
  ubicacion: null, tipo_entrega: null, vistas_count: 0, ventas_count: 0, allow_appointments: false, created_at: "2026-12-01T00:00:00Z", vendedor_nombre: "Ana", profiles: null, product_categories: [],
};
const VENDEDOR = { id: "v1", nombre: "Ana", foto: null, trust_level: "nuevo", metodos_pago_aceptados: null, average_rating: 0, reviews_count: 0, total_sales: 0 };
const FICHA = { purchaseIntentKey: "k1", seller: VENDEDOR, reviews: [], coupons: [], isFavorite: false, user: null, isOwner: false, deliveryLabel: "" };

/** La publicación como sale de la base: sin unidad, ni siquiera trae el campo. */
const fila = (unidad?: string) => ({ ...PUBLICACION, ...(unidad && { unidad_precio: unidad }) });

interface Sitio {
  archivo: string;
  exporta: string;
  props: (unidad?: string) => object;
  dice: string;
  reales?: string[];
  stubs?: Record<string, object>;
}

const DE_LA_TARJETA = {
  "@/hooks/use-favorite": { useFavorite: () => ({ isFavorite: false, isPending: false, toggle: nada }) },
  "@/hooks/use-visible-impression": { useVisibleImpression: nada },
};

const SITIOS: Record<string, Sitio> = {
  "la tarjeta": {
    archivo: "components/product/product-card.tsx", exporta: "ProductCard", dice: "$6,000/mes",
    props: (unidadPrecio) => ({ ...PUBLICACION, imagen: null, vendedor: VENDEDOR, rating: 0, reviewsCount: 0, modoPrecio: "precio", unidadPrecio }),
    stubs: DE_LA_TARJETA,
  },
  "las filas del inicio": {
    archivo: "components/home/product-carousel.tsx", exporta: "ProductCarousel", dice: "$6,000/mes",
    props: (unidad) => ({ fila: "recientes", products: [fila(unidad)] }),
    reales: ["@/components/product/product-card", "@/components/shared/fila-recordada"],
    stubs: {
      ...DE_LA_TARJETA,
      "embla-carousel-react": { default: () => [nada] },
      "@/components/layout/session-data-provider": { useSessionUI: (_clave: string, inicial: unknown) => [inicial, nada] },
    },
  },
  "«Más productos»": {
    archivo: "components/home/mas-productos.tsx", exporta: "MasProductos", dice: "$6,000/mes",
    props: (unidad) => ({ initialCursor: "c", lista: [fila(unidad)] }),
    reales: ["@/components/product/product-card"],
    stubs: DE_LA_TARJETA,
  },
  "la cuadrícula del perfil y de una tienda": {
    archivo: "app/(marketplace)/perfil/profile-tabs.tsx", exporta: "ProfileProducts", dice: "$6,000/mes",
    props: (unidad) => ({ products: [fila(unidad)], isVendedor: false }),
    reales: ["@/components/product/foto-publicacion"],
    stubs: {
      "next/navigation": { useSearchParams: () => new URLSearchParams(), usePathname: () => "/vendedor/v1", useRouter: () => ({}) },
      "@dnd-kit/core": { DndContext: Pasa, useSensor: nada, useSensors: nada },
      "@dnd-kit/sortable": { SortableContext: Pasa, useSortable: () => ({ transform: null, isDragging: false }) },
      "@dnd-kit/utilities": { CSS: { Transform: { toString: nada } } },
    },
  },
  "el directorio de una comunidad": {
    archivo: "components/comunidades/directorio/comercio-tarjeta.tsx", exporta: "ComercioTarjeta", dice: "$6,000/mes",
    props: (unidadPrecio) => ({ comercio: { userId: "v1", nombre: "Ana", foto: null, categoria: null, productos: [{ id: "p1", titulo: "Cuarto", href: null, imagen: null, precio: 6000, modoPrecio: null, unidadPrecio }] } }),
  },
  "una publicación de «Siguiendo»": {
    archivo: "components/home/store-post.tsx", exporta: "StorePost", dice: "$6,000 por mes",
    props: (unidadPrecio) => ({ id: "p1", href: "/inmuebles/cuarto", storeId: "v1", store: "Ana", tier: "nuevo", title: "Cuarto", price: 6000, unidadPrecio, rating: 0, count: 0 }),
  },
  "la lista del mapa": {
    archivo: "components/map/publication-results-drawer.tsx", exporta: "PublicationResultsDrawer", dice: "$6,000 por mes",
    props: (unidad) => ({ feature: { count: 1, precision: "aproximada" }, data: { list_total: 1, list_seller_total: 1, listings: [fila(unidad)] }, pending: false, error: null }),
    stubs: {
      "@radix-ui/react-dialog": { Root: Pasa, Portal: Pasa, Overlay: Pasa, Content: Pasa, Title: Pasa, Description: Pasa, Close: Pasa },
      "framer-motion": { AnimatePresence: Pasa, motion: { div: Pasa }, useDragControls: () => ({ start: nada }) },
    },
  },
  "la ficha en el teléfono": {
    archivo: "components/product/product-detail-mobile.tsx", exporta: "ProductDetailMobile", dice: "$6,000 por mes",
    props: (unidad) => ({ ...FICHA, product: fila(unidad) }),
  },
  "la ficha en la computadora": {
    archivo: "components/product/product-detail-desktop.tsx", exporta: "ProductDetailDesktop", dice: "$6,000 por mes",
    props: (unidad) => ({ ...FICHA, product: fila(unidad) }),
  },
};

/** El HTML de ese sitio con la publicación cobrada por esa unidad. */
async function pintar({ archivo, exporta, props, reales = [], stubs }: Sitio, unidad?: string): Promise<string> {
  const suyas = props(unidad);
  const modulo = await cargarReal<Record<string, ComponentType<object>>>(archivo, {
    stubs: {
      "next/link": { default: Pasa }, "@/components/auth/auth-link": { default: Pasa },
      "next/navigation": { useSearchParams: () => new URLSearchParams(), usePathname: () => "/", useRouter: () => ({}) },
      "@/hooks/use-infinite-cursor": { useInfiniteCursor: () => ({ items: (suyas as { lista?: object[] }).lista, hasMore: false }) },
      ...stubs,
    },
    aislarEntrada: { reales: ["react", "@vicino/shared", "@/lib/utils", "@/lib/price-mode", "@/lib/precio/unidad-del-precio", "@/components/shared/price-display", ...reales] },
  });
  const Componente = modulo[exporta];
  assert.ok(Componente, `${archivo} ya no exporta ${exporta}`);
  return renderToStaticMarkup(createElement(Componente, suyas));
}

for (const [nombre, sitio] of Object.entries(SITIOS)) {
  test(`${nombre}: dice «${sitio.dice}», y sin unidad solo el precio`, async () => {
    const conUnidad = (await pintar(sitio, "mes")).replace(/<[^>]+>/g, "");
    assert.ok(conUnidad.includes(sitio.dice), conUnidad);
    const sola = await pintar(sitio);
    assert.match(sola, />\$6,000</);
    assert.equal(sola.replace(/<[^>]+>/g, "").split("$").length, 2, "un solo precio a la vista");
  });
}

test("con la cinta de Negociable, un precio que no cabe junto a ella baja de renglón y no la toca", async () => {
  const tarjeta = SITIOS["la tarjeta"]!;
  const negociable: Sitio = { ...tarjeta, props: (unidad) => ({ ...tarjeta.props(unidad), precio: 3600000, precioNegociable: true }) };
  // La fila dobla renglón; el hueco guarda el sitio de la cinta y la caja del precio nunca se hace más angosta que el número.
  const conCinta = /<div class="pointer-events-none absolute top-2 inset-x-2 flex flex-wrap justify-end"><span aria-hidden="true" class="h-8 w-9"><\/span><div class="ml-auto min-w-min max-w-\[calc\(100%-2\.25rem\)\] text-right">/;
  for (const unidad of [undefined, "noche"]) assert.match(await pintar(negociable, unidad), conCinta);
  assert.match(await pintar(negociable, "noche"), /<span class="[^"]*\binline-block\b[^"]*">\/noche<\/span>/);
  for (const sinCinta of [await pintar(tarjeta), await pintar(tarjeta, "noche")]) {
    assert.match(sinCinta, /<div class="pointer-events-none absolute top-2 right-2">/, "sin la cinta, es la de siempre");
  }
});

test("el chat lo pregunta una vez por producto, y mientras llega no dice nada", async () => {
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: null, rpc: { unidades_de_precio: () => ({ status: 200, body: [{ id: "p1", unidad_precio: "mes" }] }) } });
  const pintor = pintorDeCliente();
  let alMontar: Array<() => unknown> = [];
  const { UnidadEnElChat } = await cargarReal<{ UnidadEnElChat: (props: object) => unknown }>("app/(marketplace)/chat/[id]/unidad-en-el-chat.tsx", {
    stubs: { react: { ...pintor.react, useEffect: (efecto: () => unknown) => { alMontar = [...alMontar, efecto]; } } },
  });
  const barra = pintor.montar(UnidadEnElChat, { supabase: cliente, productoId: "p1" });
  assert.equal(textoDe(barra.arbol()), "");
  alMontar[0]?.();
  await new Promise((listo) => setTimeout(listo, 20));
  assert.equal(textoDe(barra.arbol()), " por mes");
  assert.deepEqual(peticiones.map(({ recurso, cuerpo }) => [recurso, cuerpo]), [["rpc/unidades_de_precio", { p_ids: ["p1"] }]]);
});
