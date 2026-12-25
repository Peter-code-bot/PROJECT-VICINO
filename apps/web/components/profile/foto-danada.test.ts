/**
 * Una foto dañada no deja el recortador vacío con el botón apagado: lo dice y se cierra, para elegir otra.
 * El de publicar es también el del logo; el redondo, el de la foto de perfil.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, espia } from "../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

for (const [archivo, componente, foto] of [
  ["components/product/product-media-cropper.tsx", "ProductMediaCropper", { mediaSrc: "blob:foto", mediaType: "image" }],
  ["components/profile/avatar-cropper-modal.tsx", "AvatarCropperModal", { imageSrc: "blob:foto" }],
] as const) {
  test(`${componente}: si la foto no abre, avisa y se cierra`, async () => {
    const pintor = pintorDeCliente();
    const { react, correr } = conEfectos(pintor.react);
    const Recortador = () => null;
    const avisos = espia<[string, object?]>();
    const cerrado = espia();
    const modulo = await cargarReal<Record<string, (props: object) => unknown>>(archivo, {
      stubs: {
        react,
        "react-dom": { createPortal: (hijos: unknown) => hijos },
        "react-easy-crop": { default: Recortador },
        sonner: { toast: { error: avisos } },
      },
      aislarEntrada: { reales: [] },
      globales: { document: { body: {} } },
    });
    const pantalla = pintor.montar(modulo[componente]!, { open: true, ...foto, onCancel: cerrado, onSave: async () => {}, onCropComplete: () => {} });
    pantalla.arbol();
    correr();
    const { mediaProps } = buscarElementos(pantalla.arbol(), Recortador)[0]!.props as { mediaProps: { onError: () => void } };
    mediaProps.onError();
    assert.equal(avisos.llamadas[0]?.[0], "No pudimos abrir esa foto. Elige otra.");
    assert.equal(cerrado.llamadas.length, 1);
  });
}
