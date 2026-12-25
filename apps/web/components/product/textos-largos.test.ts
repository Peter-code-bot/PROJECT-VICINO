/**
 * Una palabra larguísima en el título o en una reseña se salía de la pantalla del
 * teléfono. `overflow-wrap` se hereda: donde va en el contenedor, cubre lo de adentro.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { textoDe } from "../../lib/pruebas/pintar-cliente";

const LARGO = "Mad" + "e".repeat(90) + "ra";
const clasesDe = (elemento: { props?: Record<string, unknown> } | undefined) => String(elemento?.props?.className ?? "").split(" ");

for (const [donde, archivo, exporta] of [
  ["teléfono", "components/product/product-detail-mobile.tsx", "ProductDetailMobile"],
  ["computadora", "components/product/product-detail-desktop.tsx", "ProductDetailDesktop"],
] as const) {
  test(`el título de la ficha se parte: ${donde}`, async () => {
    const modulo = await cargarReal<Record<string, (props: object) => unknown>>(archivo, {
      stubs: {
        "next/navigation": { usePathname: () => "/hogar/mesa", useRouter: () => ({}), useSearchParams: () => new URLSearchParams() },
        "@/lib/chat/entrada-chat": { enlaceAlChat: () => ({}), textoDeCompra: () => "" },
      },
      aislarEntrada: { reales: [] },
    });
    const ficha = modulo[exporta]!({ product: { id: "p1", titulo: LARGO, estatus: "disponible" }, seller: { id: "v1" }, user: null });
    const [titulo] = buscarElementos(ficha, "h1");
    assert.equal(textoDe(titulo), LARGO);
    assert.ok(clasesDe(titulo).includes("break-words"));
    if (donde === "teléfono") return;
    // En una fila o en una rejilla, sin min-w-0 la palabra ensancha su columna en vez de partirse.
    assert.ok(clasesDe(titulo).includes("min-w-0"));
    const columna = buscarElementos(ficha, "div").map(clasesDe).find((clases) => clases.includes("lg:sticky"));
    assert.ok(columna?.includes("min-w-0"));
  });
}

test("en la tienda, la reseña se parte y el nombre de quien la escribió no empuja la fecha", async () => {
  const { TarjetaDeResena } = await cargarReal<{ TarjetaDeResena: (props: object) => unknown }>("app/(marketplace)/perfil/profile-tabs.tsx", {
    stubs: { "next/navigation": {}, "@vicino/shared": { publicProfileName: () => "Ana", formatDate: () => "hoy" } },
    aislarEntrada: { reales: [] },
  });
  const tarjeta = TarjetaDeResena({ r: { id: "r1", rating: 5, comentario: LARGO, created_at: "2026-12-01", review_type: "buyer_to_seller", profiles: null, products_services: null } });
  const [comentario] = buscarElementos(tarjeta, "p");
  assert.equal(textoDe(comentario), LARGO);
  assert.ok(clasesDe(comentario).includes("break-words"));
  const nombre = buscarElementos(tarjeta, "span").find((span) => textoDe(span) === "Ana");
  assert.ok(["min-w-0", "truncate"].every((clase) => clasesDe(nombre).includes(clase)));
});

test("ficha, tienda, búsqueda, reseñas y tarjetas parten lo que no cabe", async () => {
  for (const [archivo, marca] of [
    ["../../app/(marketplace)/[categoria]/[slug]/page.tsx", 'data-navigation-kind="product"'],
    ["../../app/(marketplace)/vendedor/[id]/page.tsx", "data-interaccion-tienda={id}"],
    ["../../app/(marketplace)/buscar/page.tsx", "max-w-7xl"],
    ["../../app/(marketplace)/buscar/usuarios/page.tsx", "max-w-3xl"],
    ["./product-reviews-drawer.tsx", "flex-1 overflow-y-auto"],
    ["./product-card.tsx", "<h3"],
  ] as const) {
    const lineas = (await readFile(new URL(archivo, import.meta.url), "utf8")).split("\n").filter((linea) => linea.includes(marca));
    assert.equal(lineas.length, 1, `${archivo}: una sola línea con ${marca}`);
    assert.match(lineas[0]!, /[" ]break-words[ "]/, archivo);
  }
});
