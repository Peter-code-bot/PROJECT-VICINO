/**
 * En computadora, los botones de la ficha van en una columna `sticky`, y una columna así
 * encierra el z-index de lo que lleva dentro: las hojas de citas, de cupones y de reportar,
 * que se abren desde ella, no suben más que la columna. Las reseñas van después; con la
 * columna sin z-index propio les quedaban encima, y no se podía tocar el calendario.
 * Medido en Chrome con las piezas reales: con z-10 todavía se colaba su botón «+».
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";

/** Las clases de cada `div` de la ficha, en computadora. */
async function clasesDeLaFicha(): Promise<string[][]> {
  const { ProductDetailDesktop } = await cargarReal<{ ProductDetailDesktop: (props: object) => unknown }>(
    "components/product/product-detail-desktop.tsx",
    {
      stubs: {
        "next/navigation": { usePathname: () => "/belleza/corte", useRouter: () => ({}), useSearchParams: () => new URLSearchParams() },
        "@/lib/chat/entrada-chat": { enlaceAlChat: () => ({}), textoDeCompra: () => "" },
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
  return buscarElementos(ficha, "div").map(({ props }) => String(props?.className ?? "").split(" "));
}

/** La única que lleva esa clase, y la capa que le pone lo que empieza con `prefijo`. */
function capaDe(clases: string[][], marca: string, prefijo: string): number {
  const conMarca = clases.filter((lista) => lista.includes(marca));
  assert.equal(conMarca.length, 1, `una sola pieza con ${marca}`);
  return Number(conMarca[0]!.find((clase) => clase.startsWith(prefijo))?.slice(prefijo.length).replace(/[[\]]/g, "") ?? 0);
}

const VISOR = 50;

test("la columna de los botones va encima de las reseñas y debajo del visor de fotos", async () => {
  const columna = capaDe(await clasesDeLaFicha(), "lg:sticky", "lg:z-");
  assert.ok(columna > 10, "las reseñas van después, y su botón «+» lleva z-10");
  assert.ok(columna < VISOR, "el visor de fotos se abre en la otra columna y tiene que taparla");
});

test("con una hoja abierta, la columna sube también sobre la franja de estado y el encabezado", async () => {
  const clases = await clasesDeLaFicha();
  const conHoja = capaDe(clases, "lg:sticky", "lg:has-[[data-modal-open=true]]:z-");
  assert.ok(conHoja > capaDe(clases, "top-(--cabecera-alto)", "z-"), "la franja («Ver como visitante», «Pausada») tapaba el título de la hoja");
  assert.ok(conHoja > 40, "en una tableta vertical sigue el encabezado del teléfono, con z-40");
  assert.ok(conHoja < VISOR, "sigue debajo del visor de fotos");
});

test("las hojas que se abren desde la columna llevan la marca que la hace subir", async () => {
  for (const hoja of ["./appointment-scheduler.tsx", "./bottom-sheet.tsx", "../moderation/report-modal.tsx"]) {
    assert.match(await readFile(new URL(hoja, import.meta.url), "utf8"), /data-modal-open="true"/, hoja);
  }
});
