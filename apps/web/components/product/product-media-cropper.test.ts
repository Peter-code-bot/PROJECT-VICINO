/**
 * La portada de un video se saca del fotograma que se ve al confirmar. Si no se puede sacar, el
 * video sigue adelante sin ella: repetir el intento da lo mismo y la otra salida es quitarlo.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

const VIDEO = new File(["v"], "recorrido.mp4", { type: "video/mp4" });
const PORTADA = new Blob(["p"], { type: "image/jpeg" });
const noSePuede = async (): Promise<Blob> => { throw new Error("Canvas is empty"); };

/** Abre el recortador con un archivo ya encuadrado y toca «Recortar y usar». */
async function recortar({ tipo = "video", lienzo = true, sacar }: { tipo?: "video" | "image"; lienzo?: boolean; sacar: () => Promise<Blob> }) {
  const pintor = pintorDeCliente();
  const { react, correr } = conEfectos(pintor.react);
  const Recortador = () => null;
  const salio = espia<[object]>();
  const cancelo = espia();
  const avisos = espia<[string]>();
  const { ProductMediaCropper } = await cargarReal<{ ProductMediaCropper: (props: object) => unknown }>("components/product/product-media-cropper.tsx", {
    stubs: {
      react,
      "react-dom": { createPortal: (hijos: unknown) => hijos },
      "react-easy-crop": { default: Recortador },
      "@/lib/crop-image": { getCroppedProductBlob: sacar },
      sonner: { toast: Object.assign(avisos, { error: avisos }) },
    },
    aislarEntrada: { reales: [] },
    globales: {
      document: { body: {}, createElement: () => ({ getContext: () => (lienzo ? { drawImage: () => {} } : null), toDataURL: () => "data:image/jpeg;base64,AA==" }) },
      setTimeout: () => 0,
      clearTimeout: () => {},
      console: { ...console, error: () => {} },
    },
  });
  const pantalla = pintor.montar(ProductMediaCropper, { open: true, mediaSrc: "blob:uno", mediaType: tipo, originalFile: VIDEO, onCancel: cancelo, onCropComplete: salio });
  pantalla.arbol();
  correr();
  const encuadrar = buscarElementos(pantalla.arbol(), Recortador)[0]!.props!.onCropAreaChange as (porcentaje: object, pixeles: object) => void;
  encuadrar({}, { x: 0, y: 0, width: 100, height: 100 });
  const caja = buscarElementos(pantalla.arbol(), "div").find((div) => div.props?.ref && div.props.role !== "dialog");
  if (caja) (caja.props!.ref as { current: unknown }).current = { querySelector: () => ({ videoWidth: 640, videoHeight: 480 }) };
  await pantalla.tocar("Recortar y usar");
  return {
    salio: salio.llamadas.map(([uno]) => uno), cancelo: cancelo.llamadas.length, avisos: avisos.llamadas.map(([dice]) => dice),
    alerta: buscarPorProp(pantalla.arbol(), "role", "alert").length > 0,
  };
}

test("con portada, el video sale con la que se encuadró", async () => {
  const { salio, avisos } = await recortar({ sacar: async () => PORTADA });
  assert.deepEqual([salio, avisos], [[{ type: "video", file: VIDEO, segundoPortada: 0, portada: PORTADA }], []]);
});

for (const [caso, opciones] of [
  ["falla el recorte", { sacar: noSePuede }],
  ["el teléfono no da el lienzo", { sacar: async () => PORTADA, lienzo: false }],
] as const) {
  test(`si no se puede sacar la portada porque ${caso}, el video sigue y se avisa`, async () => {
    const { salio, cancelo, avisos, alerta } = await recortar(opciones);
    assert.deepEqual(salio, [{ type: "video", file: VIDEO, segundoPortada: 0, portada: null }]);
    assert.deepEqual([cancelo, alerta], [0, false]);
    assert.deepEqual(avisos, ["No pudimos usar la portada que encuadraste. El video se publica igual."]);
  });
}

test("una foto que no se puede recortar no sale: se dice y se puede reintentar", async () => {
  const { salio, alerta } = await recortar({ tipo: "image", sacar: noSePuede });
  assert.deepEqual([salio.length, alerta], [0, true]);
});
