"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useBodyScrollLock } from "@/hooks/use-body-scroll-lock";
import { useCerrarConEscape } from "@/hooks/use-cerrar-con-escape";
import { useFocoEnVentana } from "@/hooks/use-foco-en-ventana";
import Cropper from "react-easy-crop";
import { ZoomIn, ZoomOut, RotateCcw, Loader2 } from "lucide-react";
import { getCroppedBlob, type CropArea } from "@/lib/crop-image";
import { reportarError } from "@/lib/observability/reportar";
import { toast } from "sonner";

interface AvatarCropperModalProps {
  open: boolean;
  imageSrc: string | null;
  onCancel: () => void;
  onSave: (blob: Blob) => Promise<void>;
  saving?: boolean;
}

export function AvatarCropperModal({
  open,
  imageSrc,
  onCancel,
  onSave,
  saving: subiendo = false,
}: AvatarCropperModalProps) {
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [croppedArea, setCroppedArea] = useState<CropArea | null>(null);
  const [mounted, setMounted] = useState(false);
  const [recortando, setRecortando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saving = subiendo || recortando;

  // Mounted gate guarantees document.body exists before createPortal runs;
  // also avoids SSR hydration mismatch on the portaled subtree.
  // eslint-disable-next-line react-hooks/set-state-in-effect -- portal mount-detection pattern; same shape as account-menu-drawer.tsx
  useEffect(() => setMounted(true), []);
  useBodyScrollLock(mounted && open && !!imageSrc);

  // Va en onCropAreaChange: onCropComplete no avisa cuando la posición la cambia la app, como «Restablecer».
  const onCropDone = useCallback((_: unknown, pixels: CropArea) => {
    setCroppedArea(pixels);
  }, []);

  function reset() {
    setCrop({ x: 0, y: 0 });
    setZoom(1);
  }

  async function handleSave() {
    if (!imageSrc || !croppedArea) return;
    setRecortando(true);
    setError(null);
    try {
      // El encuadre se queda: si la subida falla, quien sube avisa y aquí se vuelve a intentar.
      await onSave(await getCroppedBlob(imageSrc, croppedArea));
    } catch (err) {
      reportarError(err, { tags: { action: "recortar_foto_de_perfil" } });
      setError("No se pudo recortar la imagen. Intenta de nuevo o cancela y elige otra.");
    }
    setRecortando(false);
  }

  function handleCancel() {
    if (saving) return;
    setError(null);
    reset();
    setCroppedArea(null);
    onCancel();
  }
  // Escape (y el Atras de Android) = Cancelar; mientras guarda no hace nada.
  useCerrarConEscape(mounted && open && !!imageSrc && !saving, handleCancel);
  const ventanaRef = useRef<HTMLDivElement>(null);
  useFocoEnVentana(mounted && open && !!imageSrc, ventanaRef);

  if (!mounted || !open || !imageSrc) return null;

  // Portal to body so the modal's `position: fixed` covers the viewport
  // instead of being constrained to PageSwipeWrapper's transform ancestor
  // (introduced in Phase 6).
  return createPortal(
    <div
      className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={handleCancel}
      // Modal: sin la marca, el cromo nativo de iOS queda encima del recorte.
      data-modal-open="true"
      ref={ventanaRef}
      role="dialog"
      aria-modal="true"
      aria-label="Ajusta tu foto de perfil"
    >
      <div className="bg-card w-full max-w-md max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] rounded-3xl overflow-hidden overflow-y-auto shadow-2xl border border-border acostado:grid acostado:h-full acostado:max-w-2xl acostado:grid-cols-2 acostado:grid-rows-[auto_auto_auto_1fr]" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="px-6 pt-5 pb-3 border-b border-border/60 acostado:col-start-2 acostado:pt-3">
          <h2 className="text-lg font-bold text-foreground">Ajusta tu foto de perfil</h2>
          <p className="text-xs text-muted-foreground mt-0.5">Arrastra para reposicionar y usa el deslizador para zoom</p>
        </div>

        {/* Cropper area. Cede alto en una pantalla baja y va a la izquierda con el telefono acostado: ver
            product-media-cropper.tsx. */}
        <div className="relative w-full aspect-square min-h-40 max-h-[calc(100dvh-18rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] bg-black acostado:col-start-1 acostado:row-start-1 acostado:row-span-4 acostado:h-full acostado:max-h-none acostado:aspect-auto">
          <Cropper
            image={imageSrc}
            crop={crop}
            zoom={zoom}
            aspect={1}
            cropShape="round"
            showGrid={false}
            onCropChange={setCrop}
            onZoomChange={setZoom}
            onCropAreaChange={onCropDone}
            minZoom={1}
            maxZoom={3}
            mediaProps={{
              onError: () => {
                toast.error("No pudimos abrir esa foto. Elige otra.", { duration: 5000 });
                handleCancel();
              },
            }}
          />
        </div>

        {/* Controls */}
        <div className="px-6 py-4 space-y-3 bg-card acostado:col-start-2">
          {/* Zoom slider */}
          <div className="flex items-center gap-3">
            <ZoomOut className="w-4 h-4 text-muted-foreground shrink-0" />
            <input
              type="range"
              min={1}
              max={3}
              step={0.01}
              value={zoom}
              onChange={(e) => setZoom(Number(e.target.value))}
              className="flex-1 accent-primary"
              aria-label="Zoom"
            />
            <ZoomIn className="w-4 h-4 text-muted-foreground shrink-0" />
          </div>

          {/* Reset */}
          <button onClick={reset} className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1.5">
            <RotateCcw className="w-3 h-3" /> Restablecer
          </button>
        </div>

        {error && (
          <p role="alert" className="px-6 pb-1 text-xs text-[color:var(--danger)] acostado:col-start-2">
            {error}
          </p>
        )}

        {/* Footer */}
        <div className="px-6 pb-5 pt-2 flex gap-3 acostado:col-start-2 acostado:pb-3">
          <button
            onClick={handleCancel}
            disabled={saving}
            className="flex-1 rounded-full py-3 border border-border text-foreground font-medium hover:bg-muted transition-colors disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            onClick={handleSave}
            disabled={saving || !croppedArea}
            className="flex-1 rounded-full py-3 bg-primary text-primary-foreground font-semibold disabled:opacity-50 disabled:cursor-not-allowed hover:bg-primary/90 transition-colors flex items-center justify-center gap-2"
          >
            {saving ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Guardando...
              </>
            ) : (
              "Guardar foto"
            )}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
