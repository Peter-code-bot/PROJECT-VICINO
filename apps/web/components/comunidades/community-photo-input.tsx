"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ProductMediaCropper } from "@/components/product/product-media-cropper";
import { encogerSiPesa, MAX_BYTES_POR_IMAGEN } from "@/lib/comunidades/foto-grande";
import { CommunityPhoto } from "./community-photo";

export function CommunityPhotoInput({ nombre, foto, onChange, currentUrl, disabled }: { nombre: string; foto: File | null; onChange: (file: File | null) => void; currentUrl?: string | null; disabled?: boolean }) {
  const [source, setSource] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [preparando, setPreparando] = useState(false);
  const trabajo = useRef<AbortController | null>(null);
  useEffect(() => () => trabajo.current?.abort(), []);

  async function elegir(file: File) {
    if (!file.type.startsWith("image/") || file.size > MAX_BYTES_POR_IMAGEN) { toast.error("Elige una imagen de hasta 150 MB."); return; }
    const control = new AbortController();
    trabajo.current = control;
    setPreparando(true);
    try {
      const lista = await encogerSiPesa(file, control.signal);
      if (!control.signal.aborted) setSource(URL.createObjectURL(lista));
    } catch {
      if (!control.signal.aborted) toast.error("No pudimos abrir esa foto. Elige otra.");
    } finally {
      if (!control.signal.aborted) setPreparando(false);
    }
  }

  useEffect(() => {
    if (!foto) return;
    const url = URL.createObjectURL(foto);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- object URL lifecycle follows the selected file
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [foto]);
  useEffect(() => () => { if (source) URL.revokeObjectURL(source); }, [source]);
  return <div className="space-y-2">
    <p className="text-sm font-medium text-fg">Foto del grupo <span className="font-normal text-fg-muted">(opcional)</span></p>
    <div className="flex items-center gap-3">
      <CommunityPhoto nombre={nombre} url={foto ? preview : currentUrl} className="h-20 w-20 shrink-0 rounded-xl" />
      <div className="flex flex-wrap gap-2">
        <label className="inline-flex min-h-11 cursor-pointer items-center rounded-full bg-card-2 px-4 text-sm font-semibold text-fg">
          <span role="status">{preparando ? "Preparando la foto…" : "Elegir foto"}</span>
          <input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" className="sr-only" disabled={disabled || preparando} onChange={event => {
            const file = event.target.files?.[0]; event.target.value = "";
            if (file) void elegir(file);
          }} />
        </label>
        {foto && <button type="button" disabled={disabled} onClick={() => onChange(null)} className="min-h-11 px-3 text-sm text-fg-muted">Quitar</button>}
      </div>
    </div>
    <ProductMediaCropper open={source !== null} mediaSrc={source} mediaType="image" onCancel={() => setSource(null)} onCropComplete={result => {
      if (result.type === "image") onChange(new File([result.blob], "grupo.jpg", { type: "image/jpeg" }));
      setSource(null);
    }} />
  </div>;
}
