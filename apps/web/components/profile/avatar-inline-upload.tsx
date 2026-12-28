"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import dynamic from "next/dynamic";
import { Loader2 } from "lucide-react";
import { esFaltaDeSesion } from "@/lib/auth/falta-de-sesion";
import { reportarError } from "@/lib/observability/reportar";
import { SIN_SESION } from "@/lib/perfil/sin-sesion";
import { CACHE_INMUTABLE } from "@/lib/storage/cache";
import { AVATAR_MAX_BYTES, AVATAR_MAX_SIDE } from "@/lib/perfil/avatar-limits";
import { fileToDataURL } from "@/lib/crop-image";
import { bajarPestana } from "@/components/home/pestana-diferida";
import type { CropResult } from "@/components/product/product-media-cropper";

/**
 * El recortador se carga solo cuando hace falta. Arrastra react-easy-crop, y
 * la mayoria de las visitas a un perfil no tocan la foto; es el mismo criterio
 * que ya sigue el formulario de publicar.
 */
const bajarRecortador = bajarPestana(
  () => import("@/components/product/product-media-cropper").then((m) => m.ProductMediaCropper),
  { action: "recortar_avatar" },
);
const ProductMediaCropper = dynamic(
  bajarRecortador,
  { ssr: false, loading: () => <p role="status" className="mt-3 text-sm text-muted-foreground">Abriendo el recortador…</p> },
);

interface AvatarInlineUploadBase {
  initial: string;
  avatarUrl: string;
  onError: (msg: string) => void;
  onBusyChange?: (busy: boolean) => void;
  /**
   * Deja encuadrar la foto antes de subirla, con el MISMO recortador que ya
   * usan las fotos de publicacion.
   *
   * Hasta ahora el avatar se subia tal cual: la foto se escalaba a 800 px por
   * el lado mayor y el contenedor la recortaba con object-cover, o sea que el
   * encuadre lo decidia el CSS y a la persona le tocaba lo que saliera. Con una
   * foto apaisada, eso es una cara cortada.
   *
   * No se cambia el comportamiento de quien no lo pide: por defecto va
   * apagado, y las llamadas existentes siguen subiendo como antes.
   */
  conRecorte?: boolean;
}

type AvatarInlineUploadProps = AvatarInlineUploadBase & (
  // Quien recibe una foto ya subida puede descartarla si finalmente no la guarda.
  | { onUploadSuccess: (url: string, descartar: () => void) => void; onAvatarPrepared?: never }
  | { onAvatarPrepared: (blob: Blob) => void; onUploadSuccess?: never }
);

const MAX_SAFE_SIZE_MB = 25;

/**
 * Cuántas fotos se han mandado a subir. Fuera del componente a propósito: quien
 * regresa un paso y elige otra monta uno nuevo, y la subida del anterior sigue.
 */
let fotosMandadas = 0;

export function AvatarInlineUpload({
  initial,
  avatarUrl,
  onUploadSuccess,
  onAvatarPrepared,
  onError,
  onBusyChange,
  conRecorte = false,
}: AvatarInlineUploadProps) {
  const [processing, setProcessing] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const busy = useRef(false);
  const mounted = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [recorteSrc, setRecorteSrc] = useState<string | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    onBusyChange?.(processing || preparing || !!recorteSrc);
  }, [processing, preparing, recorteSrc, onBusyChange]);
  // Si la foto desaparece estando ocupada, su pantalla no se queda esperándola.
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  /**
   * Comprime y sube. Se extrajo del onChange para que el camino con recorte y
   * el de siempre compartan EXACTAMENTE el mismo tratamiento: si algun dia
   * cambia el tamano o la calidad, cambia para los dos a la vez.
   */
  const procesarYSubir = useCallback(
    async (origen: Blob) => {
      if (busy.current) return;
      busy.current = true;
      setProcessing(true);
      const estaFoto = ++fotosMandadas;
      onError("");
      const avisar = (msg: string) => {
        if (estaFoto === fotosMandadas && (!onAvatarPrepared || mounted.current)) onError(msg);
      };
      try {
        if (typeof window === "undefined" || !window.createImageBitmap) {
          avisar("No pudimos procesar la foto en este navegador");
          return;
        }

        let uploadBlob: Blob;
        try {
          const bmp = await window.createImageBitmap(origen);
          try {
            const scale = Math.min(1, AVATAR_MAX_SIDE / Math.max(bmp.width, bmp.height));
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(bmp.width * scale));
            canvas.height = Math.max(1, Math.round(bmp.height * scale));
            const ctx = canvas.getContext("2d");
            if (!ctx) throw new Error("No se pudo crear contexto 2d");
            ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
            const encode = (quality: number) => new Promise<Blob | null>((resolve) =>
              canvas.toBlob(resolve, "image/jpeg", quality),
            );
            let compressed = await encode(0.85);
            if (onAvatarPrepared && compressed && compressed.size > AVATAR_MAX_BYTES) {
              compressed = await encode(0.65);
            }
            if (!compressed || (onAvatarPrepared && compressed.size > AVATAR_MAX_BYTES)) {
              throw new Error("No se pudo comprimir la foto");
            }
            uploadBlob = compressed;
          } finally { bmp.close(); }
        } catch (compressErr) {
          console.warn("avatar compression failed", compressErr);
          avisar("No pudimos procesar la foto en tu dispositivo.");
          return;
        }

        if (onAvatarPrepared) {
          if (mounted.current && estaFoto === fotosMandadas) onAvatarPrepared(uploadBlob);
          return;
        }

        const supabase = (await import("@/lib/supabase/client")).createClient();
        const {
          data: { user },
          error: authError,
        } = await supabase.auth.getUser();
        // Sin señal tampoco llega el usuario, y la sesión sigue abierta.
        if (authError && !esFaltaDeSesion(authError)) throw authError;
        if (!user) {
          avisar(SIN_SESION);
          return;
        }
        const path = `${user.id}/avatar-${Date.now()}.jpg`;
        // Un solo reintento: el fallo tipico aqui es de red — se vio en un
        // iPhone con senal debil, y al segundo intento manual entro. Con
        // upsert:true reintentar sobre el mismo path es seguro.
        const subir = () =>
          supabase.storage
            .from("avatars")
            .upload(path, uploadBlob, { upsert: true, cacheControl: CACHE_INMUTABLE });

        let { error: upErr } = await subir();
        if (upErr) {
          await new Promise((r) => setTimeout(r, 1500));
          ({ error: upErr } = await subir());
        }
        if (upErr) throw upErr;
        const { data: urlData } = supabase.storage.from("avatars").getPublicUrl(path);
        const descartar = async () => {
          try {
            const { error } = await supabase.storage.from("avatars").remove([path]);
            if (error) throw error;
          } catch (err) {
            // Sobra un archivo y nada más: a la persona no se le avisa.
            reportarError(err, { tags: { action: "avatar_discard" } });
          }
        };
        if (estaFoto === fotosMandadas && onUploadSuccess) onUploadSuccess(urlData.publicUrl, descartar);
        else void descartar();
      } catch (err) {
        // Nunca ensenar err.message: en Safari un fallo de red da
        // "Load failed" y el cliente de Supabase le pega el host del
        // proyecto. El vendedor veia eso en ingles.
        //
        // Pero el detalle SI se reporta. Desde que la foto es obligatoria en el
        // onboarding, este catch dejo de ser una molestia y paso a ser un muro:
        // quien no consigue subirla no puede continuar. Con solo un
        // console.warn, ese muro era invisible desde fuera — nadie se enteraba
        // de cuanta gente se quedaba parada aqui ni de por que.
        console.warn("avatar upload failed", err);
        reportarError(err, { tags: { action: "avatar_upload" } });
        avisar("No se pudo subir la foto. Revisa tu conexión e inténtalo de nuevo.");
      } finally {
        busy.current = false;
        setProcessing(false);
      }
    },
    [onAvatarPrepared, onError, onUploadSuccess],
  );

  function alRecortar(resultado: CropResult) {
    setRecorteSrc(null);
    // El recortador tambien sabe de video, pero aqui la entrada esta limitada a
    // imagenes por el accept del input. Se comprueba igual en vez de afirmarlo:
    // si algun dia el accept cambia, esto no sube un archivo que no toca.
    if (resultado.type !== "image") return;
    void procesarYSubir(resultado.blob);
  }

  return (
    <div className="flex flex-col items-center justify-center mb-6">
      <div className="relative w-[72px] h-[72px] rounded-full bg-muted overflow-hidden shrink-0">
        {avatarUrl ? (
          <img src={avatarUrl} alt="Avatar" className="w-full h-full object-cover" />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-2xl font-bold text-muted-foreground">
            {initial}
          </div>
        )}
        {(processing || preparing) && (
          <div className="absolute inset-0 bg-black/60 flex items-center justify-center">
            <Loader2 className="w-5 h-5 text-white animate-spin" />
          </div>
        )}
      </div>
      <div className="mt-3">
        <input
          ref={fileInput}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          disabled={processing || preparing || !!recorteSrc}
          onChange={async (e) => {
            const file = e.target.files?.[0];
            // El input se limpia SIEMPRE. Sin esto, elegir la misma foto dos
            // veces seguidas (por ejemplo tras cancelar el recorte) no dispara
            // otro change y parece que el boton dejo de funcionar.
            e.target.value = "";
            if (!file || busy.current || recorteSrc) return;
            if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
              onError("Elige una imagen JPG, PNG o WebP.");
              return;
            }
            if (file.size > MAX_SAFE_SIZE_MB * 1024 * 1024) {
              onError(`La imagen es demasiado grande (máx ${MAX_SAFE_SIZE_MB}MB)`);
              return;
            }

            if (conRecorte) {
              busy.current = true;
              setPreparing(true);
              try {
                const [foto] = await Promise.all([fileToDataURL(file), bajarRecortador()]);
                // Sin recortador no se abre nada: con la foto puesta la pantalla se quedaría ocupada.
                if (bajarRecortador.yaLlego()) setRecorteSrc(foto);
                else if (mounted.current) onError("No pudimos abrir el editor de fotos. Revisa tu conexión y elige tu foto otra vez.");
              } catch {
                onError("No pudimos abrir esa foto. Prueba con otra.");
              } finally {
                busy.current = false;
                setPreparing(false);
              }
              return;
            }

            await procesarYSubir(file);
          }}
        />
        <button type="button" disabled={processing || preparing || !!recorteSrc}
          onClick={() => fileInput.current?.click()}
          className="min-h-12 rounded-xl px-4 py-3 text-sm font-medium text-brand-texto hover:underline disabled:opacity-50">
          {avatarUrl ? "Cambiar foto" : "Subir foto"}
        </button>
      </div>

      {(preparing || processing) && (
        <p role="status" className="mt-2 text-sm text-muted-foreground">
          {preparing || onAvatarPrepared ? "Preparando foto…" : "Subiendo foto…"}
        </p>
      )}

      {recorteSrc && (
        <ProductMediaCropper
          open
          mediaSrc={recorteSrc}
          mediaType="image"
          onCancel={() => setRecorteSrc(null)}
          onCropComplete={alRecortar}
        />
      )}
    </div>
  );
}
