/**
 * El recortador de la foto de perfil se baja al elegir una foto. Si no llega, se dice y la pantalla sigue como estaba,
 * sin quedarse ocupada; al elegir la foto otra vez se vuelve a pedir.
 *
 * Desde apps/web:
 *   node --import tsx --test components/profile/recortador-que-no-baja.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

const NO_BAJO = "No pudimos abrir el editor de fotos. Revisa tu conexión y elige tu foto otra vez.";
const Recortador = () => null;

for (const [archivo, componente, pieza, exporta] of [
  ["components/profile/avatar-inline-upload.tsx", "AvatarInlineUpload", "@/components/product/product-media-cropper", "ProductMediaCropper"],
  ["components/profile/avatar-with-upload.tsx", "AvatarWithUpload", "./avatar-cropper-modal", "AvatarCropperModal"],
] as const) {
  test(`${componente}: si el recortador no baja, lo dice y al elegir la foto otra vez se abre`, async () => {
    const red = { hay: false };
    const avisos: string[] = [];
    const reportes: unknown[] = [];
    let ocupada = false;
    const pintor = pintorDeCliente();
    const { react, correr } = conEfectos(pintor.react);
    const modulo = await cargarReal<Record<string, (props: object) => unknown>>(archivo, {
      stubs: {
        react: { ...react, useCallback: (fn: unknown) => fn, useSyncExternalStore: () => false, startTransition: (fn: () => void) => fn() },
        "next/dynamic": { default: () => Recortador },
        [pieza]: { get [exporta]() { if (!red.hay) throw new Error("ChunkLoadError"); return Recortador; } },
        "@/lib/crop-image": { fileToDataURL: async () => "data:image/jpeg;base64,AA==" },
        "@/lib/observability/reportar": { reportarError: (...reporte: unknown[]) => { reportes.push(reporte); } },
        sonner: { toast: { error: (texto: string) => { avisos.push(texto); } } },
      },
      aislarEntrada: { reales: ["@/components/home/pestana-diferida"] },
    });
    const pantalla = pintor.montar(modulo[componente]!, {
      initial: "A", avatarUrl: "", conRecorte: true, onUploadSuccess: () => {},
      onError: (texto: string) => { avisos.push(texto); },
      onBusyChange: (busy: boolean) => { ocupada = busy; },
      userId: "u1", currentAvatarUrl: null, displayName: "Ana", isOwnProfile: true,
    });
    const pintar = () => { pantalla.arbol(); correr(); return pantalla.arbol(); };
    const elegir = async () => {
      const campo = buscarElementos(pintar(), "input")[0]!.props as { disabled?: boolean; onChange: (evento: object) => unknown };
      assert.ok(!campo.disabled, "se puede elegir otra vez");
      await campo.onChange({ target: { value: "", files: [new File(["x"], "foto.jpg", { type: "image/jpeg" })] } });
    };
    assert.equal(buscarElementos(pintar(), Recortador).length, 0, "nadie ha elegido una foto");

    await elegir();
    assert.equal(buscarElementos(pintar(), Recortador).length, 0);
    assert.deepEqual(avisos, [NO_BAJO]);
    assert.equal(ocupada, false, "la pantalla no se queda con los botones apagados");
    assert.equal(reportes.length, 1);

    red.hay = true;
    await elegir();
    assert.equal(buscarElementos(pintar(), Recortador).length, 1);
    assert.equal(avisos.length, 1);
  });
}
