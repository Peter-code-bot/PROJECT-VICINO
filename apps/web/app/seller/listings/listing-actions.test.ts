/**
 * Quien ya vendió lo que tenía puede decirlo, sin borrar la publicación ni esconderla
 * como si fuera otra cosa. Se tocan los botones del componente real.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../../lib/pruebas/pintar-cliente";

type Modulo = typeof import("./listing-actions");
type Props = Parameters<Modulo["ListingActions"]>[0];

const Hoja = () => null;

async function abrir(props: Partial<Props>, respuesta: unknown = { success: true }) {
  const pedidos: unknown[][] = [];
  const avisos: string[] = [];
  const pintor = pintorDeCliente();
  const { ListingActions } = await cargarReal<Modulo>("app/seller/listings/listing-actions.tsx", {
    aislarEntrada: { reales: ["@/hooks/use-optimistic-mutation", "@/lib/sin-lanzar", "@/lib/publicaciones/agotada"] },
    globales: { document: { body: "cuerpo" } },
    stubs: {
      react: pintor.react,
      sonner: { toast: { success: (texto: string) => avisos.push(texto) } },
      "react-dom": { createPortal: (hijo: unknown, sitio: unknown) => (assert.equal(sitio, "cuerpo"), hijo) },
      "@/components/product/enlace-y-qr": { EnlaceYQr: Hoja },
      "@/lib/avisar-error": { avisarError: (texto: string) => avisos.push(`mal: ${texto}`) },
      "@/app/(marketplace)/vender/actions": {
        toggleProductStatus: async (...datos: unknown[]) => { pedidos.push(datos); return respuesta; },
      },
    },
  });
  const fila = pintor.montar(ListingActions, { id: "p1", estatus: "disponible", enRevision: false, tipo: "producto", ruta: "/ropa/playera-1", ...props });
  return { fila, pedidos, avisos };
}

test("una que se ve se marca como agotada, y se puede volver a vender", async () => {
  const { fila, pedidos, avisos } = await abrir({});
  await fila.tocar("Marcar agotada");
  assert.deepEqual(pedidos, [["p1", "agotado"]]);
  assert.match(avisos[0] ?? "", /nadie más la ve/);
  await fila.tocar("Volver a vender");
  assert.deepEqual(pedidos.at(-1), ["p1", "disponible"]);
  assert.ok(fila.botones().includes("Marcar agotada"));
});

test("si no se pudo, vuelve a como estaba y dice por qué", async () => {
  const { fila, avisos } = await abrir({}, { error: "Esa publicación ya no está disponible." });
  await fila.tocar("Marcar agotada");
  assert.ok(fila.botones().includes("Marcar agotada"));
  assert.deepEqual(avisos, ["mal: Esa publicación ya no está disponible."]);
});

test("el ojo de una agotada la muestra: no ofrece ocultar lo que nadie ve", async () => {
  const { fila, pedidos } = await abrir({ estatus: "agotado" });
  assert.ok(!fila.botones().includes("Ocultar publicación"));
  await fila.tocar("Mostrar publicación");
  assert.deepEqual(pedidos, [["p1", "disponible"]]);
});

test("solo de la que ven los demás se dice que está visible", async () => {
  const letrero = async (props: Partial<Props>) =>
    buscarPorProp((await abrir(props)).fila.arbol(), "aria-label", "Ocultar publicación")[0]?.title;
  assert.equal(await letrero({}), "Publicación visible (clic para ocultar)");
  assert.equal(await letrero({ enRevision: true }), "Ocultar publicación");
});

test("mientras está en revisión no se ofrece un enlace que a los demás no les abre", async () => {
  assert.ok(!(await abrir({ enRevision: true })).fila.botones().includes("Enlace y QR"));
});

test("desde el panel se saca el enlace y el QR de esa publicación", async () => {
  const { fila } = await abrir({ estatus: "agotado" });
  const hoja = () => buscarElementos(fila.arbol(), Hoja)[0]?.props as { open: boolean; ruta: string; estatus: string; onClose: () => void } | undefined;
  assert.equal(hoja(), undefined);
  await fila.tocar("Enlace y QR");
  assert.deepEqual([hoja()?.open, hoja()?.ruta, hoja()?.estatus], [true, "/ropa/playera-1", "agotado"]);
  hoja()?.onClose();
  assert.equal(hoja()?.open, false);
});

test("un servicio no se agota, y una escondida tampoco lo ofrece", async () => {
  const deAgotar = /agotada|Volver a vender/;
  for (const props of [{ tipo: "servicio" }, { tipo: "servicio", estatus: "agotado" }, { estatus: "pausado" }, { estatus: "borrador" }] as const) {
    const { fila } = await abrir(props);
    assert.deepEqual(fila.botones().filter((nombre) => deAgotar.test(nombre)), [], JSON.stringify(props));
  }
});
