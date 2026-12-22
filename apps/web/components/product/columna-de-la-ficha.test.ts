/**
 * En computadora, los botones de la ficha van en una columna `sticky`, y una columna así
 * encierra el z-index de lo que lleva dentro: las hojas de citas, de cupones y de reportar,
 * que se abren desde ella, no suben más que la columna. Las reseñas van después; con la
 * columna sin z-index propio les quedaban encima, y no se podía tocar el calendario.
 * Medido en Chrome con las piezas reales: con z-10 todavía se colaba su botón «+».
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";

test("la columna de los botones va encima de las reseñas y debajo del visor de fotos", async () => {
  const { ProductDetailDesktop } = await cargarReal<{ ProductDetailDesktop: (props: object) => unknown }>(
    "components/product/product-detail-desktop.tsx",
    {
      stubs: {
        "next/navigation": { usePathname: () => "/belleza/corte", useRouter: () => ({}), useSearchParams: () => new URLSearchParams() },
        "@/lib/chat/entrada-chat": { enlaceAlChat: () => ({}) },
        "@/lib/price-mode": { priceFallbackLabel: () => "" },
      },
      aislarEntrada: { reales: [] },
    },
  );
  const ficha = ProductDetailDesktop({
    product: { id: "p1", titulo: "Corte", creador_id: "v1", estatus: "disponible", allow_appointments: true },
    seller: { id: "v1" },
    user: { id: "u1" },
  });
  const columnas = buscarElementos(ficha, "div")
    .map(({ props }) => String(props?.className ?? "").split(" "))
    .filter((clases) => clases.includes("lg:sticky"));
  assert.equal(columnas.length, 1, "hay una sola columna pegajosa");

  const capa = Number(columnas[0]!.find((clase) => clase.startsWith("lg:z-"))?.slice("lg:z-".length) ?? 0);
  assert.ok(capa > 10, "las reseñas van después, y su botón «+» lleva z-10");
  assert.ok(capa < 50, "el visor de fotos se abre en la otra columna con z-50 y tiene que taparla");
});
