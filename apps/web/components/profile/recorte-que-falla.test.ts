/**
 * Si el recorte de la foto de perfil falla, «Guardar foto» lo dice y deja reintentar.
 * Mientras recorta o guarda, los botones estan apagados y la ventana no se cierra.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

const AVISO = "No se pudo recortar la imagen. Intenta de nuevo o cancela y elige otra.";
const CORTE = new Blob(["corte"], { type: "image/jpeg" });
const AREA = { x: 0, y: 0, width: 10, height: 10 };

async function abrir(cortar: () => Promise<Blob>, onSave: (blob: Blob) => Promise<void> = async () => {}) {
  const pintor = pintorDeCliente();
  const { react, correr } = conEfectos(pintor.react);
  const Recortador = () => null;
  const cancelado = espia();
  const reportes = espia<[unknown, object?]>();
  const { AvatarCropperModal } = await cargarReal<{ AvatarCropperModal: (props: object) => unknown }>("components/profile/avatar-cropper-modal.tsx", {
    stubs: {
      react,
      "react-dom": { createPortal: (hijos: unknown) => hijos },
      "react-easy-crop": { default: Recortador },
      "@/lib/crop-image": { getCroppedBlob: cortar },
      "@/lib/observability/reportar": { reportarError: reportes },
    },
    aislarEntrada: { reales: [] },
    globales: { document: { body: {} } },
  });
  const pantalla = pintor.montar(AvatarCropperModal, { open: true, imageSrc: "blob:foto", onCancel: cancelado, onSave });
  pantalla.arbol();
  correr();
  const recortador = buscarElementos(pantalla.arbol(), Recortador)[0]!.props as { onCropAreaChange: (a: unknown, b: unknown) => void };
  recortador.onCropAreaChange(null, AREA);
  const apagados = () => buscarElementos(pantalla.arbol(), "button").filter((boton) => boton.props?.disabled).map((boton) => textoDe(boton).trim());
  return {
    pantalla,
    apagados,
    avisos: () => buscarPorProp(pantalla.arbol(), "role", "alert").map((props) => textoDe(props.children)),
    tocarElFondo: () => (buscarPorProp(pantalla.arbol(), "role", "dialog")[0]!.onClick as () => void)(),
    cancelado: cancelado.llamadas,
    reportes: reportes.llamadas,
  };
}

test("si el recorte falla lo dice, se reporta y se puede reintentar", async () => {
  const guardado = espia<[Blob]>();
  let intento = 0;
  const foto = await abrir(
    async () => { if (++intento === 1) throw new Error("toBlob failed"); return CORTE; },
    async (blob) => guardado(blob),
  );
  await foto.pantalla.tocar("Guardar foto");
  assert.deepEqual(foto.avisos(), [AVISO]);
  assert.equal(foto.reportes.length, 1);
  assert.deepEqual(foto.apagados(), []);
  assert.deepEqual([guardado.llamadas, foto.cancelado], [[], []]);

  await foto.pantalla.tocar("Guardar foto");
  assert.deepEqual(foto.avisos(), []);
  assert.deepEqual(guardado.llamadas, [[CORTE]]);
});

test("mientras recorta, los botones estan apagados y tocar el fondo no cierra", async () => {
  let terminar!: (blob: Blob) => void;
  const foto = await abrir(() => new Promise<Blob>((listo) => { terminar = listo; }));
  assert.deepEqual(foto.apagados(), []);
  const guardando = foto.pantalla.tocar("Guardar foto");
  assert.deepEqual(foto.apagados(), ["Cancelar", "Guardando..."]);
  foto.tocarElFondo();
  assert.equal(foto.cancelado.length, 0);
  terminar(CORTE);
  await guardando;
  foto.tocarElFondo();
  assert.equal(foto.cancelado.length, 1);
});

test("si lo que falla es la subida, se reintenta sin volver a mover la foto", async () => {
  // Quien sube avisa por su cuenta y deja la ventana abierta.
  const foto = await abrir(async () => CORTE);
  await foto.pantalla.tocar("Guardar foto");
  assert.deepEqual([foto.avisos(), foto.apagados()], [[], []]);
});
