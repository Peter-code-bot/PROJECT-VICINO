/**
 * La fila de datos de la ficha (zona y categoria) traia dormido un pedido de
 * ubicacion: al montarse, si el vendedor llegaba con coordenadas, llamaba a
 * getCurrentPosition para pintar «a X km». Nunca corrio, porque la ficha no
 * selecciona esas columnas; pero bastaba con anadirlas al select para que cada
 * ficha pidiera el permiso de ubicacion al abrirse. Aqui se comprueba que la
 * ficha no le pasa coordenadas a la fila, que la fila no mira donde esta la
 * persona aunque se las pasen, y que sigue diciendo lo mismo.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal, espia } from "../../lib/pruebas/cargar-real";

type Fila = typeof import("./meta-row");
type Ficha = Record<string, (props: object) => unknown>;

const LAT = 19.0412;
const LNG = -98.2034;
const ZONA = "Calle de prueba 1, Zona de prueba, Puebla";

/** Lo que se lee en la fila, sin etiquetas. */
const leer = (html: string) => html.replace(/<[^>]+>/g, "");

test("la fila dice la zona y la categoria, y nada de distancias", async () => {
  const { MetaRow } = await cargarReal<Fila>("components/product/meta-row.tsx");
  const pintar = (props: Parameters<Fila["MetaRow"]>[0]) => leer(renderToStaticMarkup(createElement(MetaRow, props)));

  assert.equal(pintar({ categoria: "comida-preparada", categoryName: "Comida y bebida", ubicacion: ZONA }), "Zona de prueba·Comida y bebida");
  assert.equal(pintar({ categoria: "comida-preparada", ubicacion: ZONA }), "Zona de prueba·Comida preparada", "sin nombre de categoria, sale el de la columna vieja");
  assert.equal(pintar({ categoria: "comida-preparada", categoryName: "Comida y bebida", ubicacion: null }), "Comida y bebida");
});

test("montar la fila no mira donde esta la persona, aunque le lleguen las coordenadas del vendedor", async () => {
  const pedidos = espia();
  const tocado: string[] = [];
  // Cualquier lectura de la ubicacion o de lo guardado en la pestaña queda apuntada.
  const navegador = new Proxy({}, {
    has: (_, clave) => { tocado.push(`${String(clave)} in navigator`); return clave === "geolocation"; },
    get: (_, clave) => { tocado.push(`navigator.${String(clave)}`); return clave === "geolocation" ? { getCurrentPosition: pedidos } : undefined; },
  });
  const ventana = new Proxy({}, {
    get: (_, clave) => { tocado.push(`window.${String(clave)}`); return clave === "sessionStorage" ? { getItem: () => null, setItem: () => {} } : undefined; },
  });
  const { MetaRow } = await cargarReal<{ MetaRow: (props: Record<string, unknown>) => unknown }>("components/product/meta-row.tsx", {
    // Hooks de mentira que SI corren el efecto de montaje, que es donde vivia el pedido.
    stubs: { react: { useState: (inicial: unknown) => [inicial, () => {}], useEffect: (efecto: () => void) => { efecto(); } } },
    globales: { window: ventana, navigator: navegador },
  });

  MetaRow({ categoria: "comida", ubicacion: ZONA, sellerLat: LAT, sellerLng: LNG });

  assert.equal(pedidos.llamadas.length, 0, "la ficha pidio la posicion al abrirse");
  assert.deepEqual(tocado, [], "la fila leyo la ubicacion o lo guardado en la pestaña");
});

const Marca = () => null;
const datos = {
  purchaseIntentKey: "k1",
  product: {
    id: "p1", slug: "pozol", titulo: "Pozol", descripcion: null, precio: 40, modo_precio: null, precio_negociable: false, categoria: "comida",
    tipo: "producto", estado: null, color: null, estatus: "disponible", ubicacion: ZONA, tipo_entrega: null, imagen_principal: null,
    galeria_imagenes: null, gallery_sizes: null, creador_id: "v1", vistas_count: 0, allow_appointments: false,
    appointment_start_time: null, appointment_end_time: null, appointment_duration_minutes: null, created_at: "2026-12-01T00:00:00Z",
  },
  // Como si la consulta de la ficha trajera algun dia las coordenadas del vendedor.
  seller: {
    id: "v1", nombre: "Ana", foto: null, trust_level: "nuevo", metodos_pago_aceptados: null, average_rating: 0, reviews_count: 0, total_sales: 0,
    ubicacion_lat: LAT, ubicacion_lng: LNG,
  },
  reviews: [], coupons: [], isFavorite: false, user: null, isOwner: false, deliveryLabel: "", categoryName: "Comida y bebida",
};

const FICHAS = {
  "el telefono": ["components/product/product-detail-mobile.tsx", "ProductDetailMobile"],
  "la computadora": ["components/product/product-detail-desktop.tsx", "ProductDetailDesktop"],
} as const;

for (const [donde, [archivo, exporta]] of Object.entries(FICHAS)) {
  test(`en ${donde}, la ficha no le pasa a la fila las coordenadas del vendedor`, async () => {
    const ficha = await cargarReal<Ficha>(archivo, {
      stubs: {
        "next/navigation": { usePathname: () => "/comida/pozol", useRouter: () => ({}), useSearchParams: () => new URLSearchParams() },
        "./meta-row": { MetaRow: Marca },
      },
      aislarEntrada: { reales: [] },
    });
    const [fila] = buscarElementos(ficha[exporta]!(datos), Marca);
    const props = fila?.props ?? {};
    assert.equal(props.ubicacion, ZONA, "la ficha pinta la fila con su zona");
    assert.deepEqual(Object.entries(props).filter(([, valor]) => valor === LAT || valor === LNG), []);
  });
}
