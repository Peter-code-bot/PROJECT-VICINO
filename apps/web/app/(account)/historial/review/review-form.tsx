"use client";

import { CACHE_INMUTABLE } from "@/lib/storage/cache";
import { useState, useRef, useEffect } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { Star, ImagePlus, X } from "lucide-react";
import { EnlaceExterno } from "@/components/comunidades/enlace-externo";
import { cn } from "@/lib/utils";
import { createClient } from "@/lib/supabase/client";
import { normalizarError, traducirError } from "@/lib/errores/traducir";
import { reportarError } from "@/lib/observability/reportar";
import { prepararFotoDeSolicitud } from "@/lib/solicitudes/preparar-foto";

const textoDelFallo = (error: unknown) =>
  // Una por venta: se publico desde otra pestaña o se perdio la respuesta.
  /unique_review_per_sale/.test(normalizarError(error)?.message ?? "")
    ? "Ya publicaste tu reseña de esta venta."
    : traducirError(error, "No se pudo publicar tu reseña. Intenta de nuevo.", (e) => reportarError(e, { tags: { action: "publicarResena" } }));

/** Al aparecer toma el foco. Vive aquí afuera para no volver a pedirlo en cada pintada. */
const tomarElFoco = (elemento: HTMLElement | null): void => elemento?.focus();

interface ReviewFormProps {
  saleConfirmationId: string;
  productId: string;
  reviewedId: string;
  reviewType: "buyer_to_seller" | "seller_to_buyer";
  returnHref: string;
  /** El enlace de reseñas de Google del negocio, ya comprobado. Se ofrece igual con cualquier calificación. */
  resenaGoogle: string | null;
}

export function ReviewForm({
  saleConfirmationId,
  productId,
  reviewedId,
  reviewType,
  returnHref,
  resenaGoogle,
}: ReviewFormProps) {
  const [rating, setRating] = useState(0);
  const [hoveredRating, setHoveredRating] = useState(0);
  const [comentario, setComentario] = useState("");
  const [media, setMedia] = useState<{ file: Blob; preview: string; type: "image" | "video" }[]>([]);
  const [preparando, setPreparando] = useState(false);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();
  const supabase = createClient();
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // Con el botón de Google a la vista no regresa sola: la persona decide si lo toca o vuelve.
    if (!success || resenaGoogle) return;
    const timer = window.setTimeout(() => {
      router.replace(returnHref);
      router.refresh();
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [success, resenaGoogle, returnHref, router]);

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    // Antes de cualquier salida: si no, elegir otra vez la misma foto no hace nada.
    e.target.value = "";
    if (media.length + files.length > 3) {
      setError("Máximo 3 archivos");
      return;
    }
    // El bucket review-media admite UNICAMENTE image/jpeg, image/png y
    // image/webp. Comprobado en storage.buckets, no supuesto.
    // El formulario ofrecia ademas video/mp4, video/webm y
    // video/quicktime con un tope de 50 MB: toda subida de video fallaba, y lo
    // hacia con el mensaje crudo de Supabase, en ingles, despues de que el
    // usuario ya hubiera grabado y elegido el archivo.
    //
    // Se rechaza AQUI, antes de gastar la subida, y con un mensaje que dice que
    // hacer. heic y heif tampoco: el bucket no los guarda.
    const TIPOS_ADMITIDOS = ["image/jpeg", "image/png", "image/webp"];

    for (const file of files) {
      if (!TIPOS_ADMITIDOS.includes(file.type)) {
        setError(
          file.type.startsWith("video/")
            ? "Por ahora las reseñas solo admiten fotos, no videos."
            : "Ese formato no se admite. Sube una foto en JPG, PNG o WEBP.",
        );
        return;
      }
    }
    setError("");
    // Como en Publicar: del archivo elegido solo sale la foto ya preparada, un JPG
    // de hasta 2 MB. Por eso no hay tope propio de peso, aunque el bucket guarde
    // hasta 5 MB. La que no se puede preparar no entra, y se dice por que.
    setPreparando(true);
    const avisos: string[] = [];
    for (const file of files) {
      try {
        const preparada = await prepararFotoDeSolicitud(file);
        const preview = URL.createObjectURL(preparada);
        setMedia((prev) => [...prev, { file: preparada, preview, type: "image" }]);
      } catch (fallo) {
        avisos.push(`${file.name}: ${traducirError(fallo, "No pudimos preparar el archivo.")}`);
      }
    }
    if (avisos.length > 0) setError(avisos.join(" "));
    setPreparando(false);
  }

  function removeMedia(index: number) {
    setMedia((prev) => {
      const item = prev[index];
      if (item) URL.revokeObjectURL(item.preview);
      return prev.filter((_, i) => i !== index);
    });
  }

  /**
   * La ruta EMPIEZA por el uid de quien sube, y no por el id de la venta.
   *
   * La policy "Owner upload review media" de storage.objects exige
   * (storage.foldername(name))[1] = auth.uid()::text, o sea que el primer
   * segmento tiene que ser el uid. Aqui se construia
   * `${saleConfirmationId}/...`, y el id de una confirmacion de venta no es
   * el uid de nadie: TODA subida moria con 42501 y ninguna resena con foto se
   * podia publicar. Comprobado ejerciendo las dos rutas contra produccion
   * dentro de un ROLLBACK: la vieja da 42501, la nueva entra.
   *
   * El id de la venta se conserva como segundo segmento para no perder la
   * asociacion entre el archivo y la resena a la que pertenece.
   */
  async function uploadMedia(userId: string): Promise<{ urls: string[]; subidas: string[] }> {
    const urls: string[] = [];
    const subidas: string[] = [];
    const ts = Date.now();
    for (let i = 0; i < media.length; i++) {
      const m = media[i]!;
      const path = `${userId}/${saleConfirmationId}/${ts}-${i}.jpg`;
      const { error: err } = await supabase.storage
        .from("review-media")
        .upload(path, m.file, { cacheControl: CACHE_INMUTABLE });

      if (err) {
        // Retirar lo que ya subio. Sin esto, un fallo a mitad deja archivos en
        // el bucket que ninguna resena referencia y que nadie va a encontrar:
        // asi es como aparecieron los huerfanos que hay hoy en produccion.
        await retirarFotos(subidas);
        throw new Error("No se pudo subir una de las fotos. Intenta de nuevo.");
      }

      subidas.push(path);
      const { data } = supabase.storage.from("review-media").getPublicUrl(path);
      urls.push(data.publicUrl);
    }
    return { urls, subidas };
  }

  /** Es limpieza: si falla, no tapa el motivo por el que no se publico la resena. */
  async function retirarFotos(rutas: string[]) {
    if (rutas.length > 0) await supabase.storage.from("review-media").remove(rutas).catch(() => undefined);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (rating === 0) {
      setError("Selecciona una calificación");
      return;
    }

    setError("");
    setLoading(true);

    try {
      // La sesion se comprueba ANTES de subir las fotos. Antes se leia
      // `user?.id` dentro del insert: con la sesion caducada eso viajaba como
      // undefined y la persona veia el mensaje crudo de Postgres sobre una
      // columna NOT NULL, despues de haber escrito la resena y esperado a que
      // subieran las fotos. Ahora se entera antes y no gasta el dato.
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) {
        setError("Tu sesión expiró. Vuelve a iniciar sesión para publicar tu reseña.");
        setLoading(false);
        return;
      }

      const { urls: mediaUrls, subidas } = await uploadMedia(user.id);

      const { error: insertError } = await supabase.from("reviews").insert({
        sale_confirmation_id: saleConfirmationId,
        product_id: productId,
        reviewer_id: user.id,
        reviewed_id: reviewedId,
        review_type: reviewType,
        rating,
        comentario: comentario.trim() || null,
        fotos: mediaUrls,
      });

      if (insertError) {
        // Con codigo, la base contesto que no y ninguna resena usa estas fotos. Sin
        // codigo se perdio la respuesta: pudo quedar publicada con ellas y se dejan.
        // No se espera: con la red lenta, el motivo sale igual de rapido.
        if (insertError.code) void retirarFotos(subidas);
        setError(textoDelFallo(insertError));
        setLoading(false);
        return;
      }

      setSuccess(true);
      setLoading(false);
    } catch (err) {
      setError(textoDelFallo(err));
      setLoading(false);
    }
  }

  if (success) {
    return (
      <div className="text-center py-12 space-y-4 animate-fade-in">
        <div className="w-16 h-16 mx-auto rounded-2xl bg-green-50 dark:bg-green-950/30 flex items-center justify-center">
          <span className="text-3xl">✅</span>
        </div>
        <h2 ref={tomarElFoco} tabIndex={-1} className="text-lg font-heading font-bold outline-none!">¡Reseña enviada con éxito!</h2>
        {resenaGoogle ? (
          <>
            <p className="text-sm text-muted-foreground">
              Gracias por tu feedback. Este negocio también recibe reseñas en Google. Si quieres, escribe la tuya ahí.
            </p>
            <EnlaceExterno
              href={resenaGoogle}
              className="flex min-h-11 w-full items-center justify-center rounded-md bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90"
            >
              Escribir en Google<span className="sr-only"> (se abre fuera de VICINO)</span>
            </EnlaceExterno>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Gracias por tu feedback. Redirigiendo al historial...</p>
        )}
        <button
          onClick={() => {
            router.replace(returnHref);
            router.refresh();
          }}
          className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-brand-texto hover:underline"
        >
          ← Volver al historial
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      {error && (
        <div role="alert" className="rounded-md bg-red-50 dark:bg-red-950 p-3 text-sm text-red-600 dark:text-red-400">
          {error}
        </div>
      )}

      <button type="button" onClick={() => router.push(returnHref)} disabled={loading} className="min-h-11 text-sm text-brand-texto disabled:opacity-50">Cancelar y volver al historial</button>
      {/* Star rating */}
      <div className="space-y-2">
        <label className="text-sm font-medium">Calificación</label>
        <div className="flex gap-1">
          {[1, 2, 3, 4, 5].map((star) => (
            <button
              key={star}
              type="button"
              aria-label={`${star} ${star === 1 ? "estrella" : "estrellas"}`}
              onClick={() => setRating(star)}
              onMouseEnter={() => setHoveredRating(star)}
              onMouseLeave={() => setHoveredRating(0)}
              className="p-1"
            >
              <Star
                className={cn(
                  "h-8 w-8 transition-colors",
                  star <= (hoveredRating || rating)
                    ? "fill-amber-400 text-amber-400"
                    : "fill-muted text-muted hover:text-amber-300"
                )}
              />
            </button>
          ))}
        </div>
        {rating > 0 && (
          <p className="text-xs text-muted-foreground">
            {rating === 5 && "Excelente"}
            {rating === 4 && "Muy bueno"}
            {rating === 3 && "Bueno"}
            {rating === 2 && "Regular"}
            {rating === 1 && "Malo"}
          </p>
        )}
      </div>

      {/* Comment */}
      <div className="space-y-2">
        <label htmlFor="comentario" className="text-sm font-medium">
          Comentario{" "}
          <span className="text-muted-foreground font-normal">(opcional)</span>
        </label>
        <textarea
          id="comentario"
          value={comentario}
          onChange={(e) => setComentario(e.target.value)}
          maxLength={2000}
          rows={4}
          placeholder="Comparte tu experiencia..."
          className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-primary resize-y"
        />
      </div>

      {/* Media upload */}
      <div className="space-y-2">
        <label className="text-sm font-medium">
          Fotos{" "}
          <span className="text-muted-foreground font-normal">(opcional, máx. 3)</span>
        </label>
        <div className="flex gap-2 flex-wrap">
          {media.map((m, i) => (
            <div key={i} className="relative w-20 h-20 rounded-xl overflow-hidden border border-border/50">
              {m.type === "image" ? (
                <Image src={m.preview} alt="" fill className="object-cover" />
              ) : (
                <video src={m.preview} className="w-full h-full object-cover" />
              )}
              <button
                type="button"
                onClick={() => removeMedia(i)}
                disabled={loading}
                aria-label="Quitar foto"
                className="absolute top-0 right-0 w-11 h-11 flex items-start justify-end p-1 disabled:opacity-50"
              >
                <span className="w-6 h-6 rounded-full bg-black/60 flex items-center justify-center">
                  <X className="w-3.5 h-3.5 text-white" aria-hidden="true" />
                </span>
              </button>
              {m.type === "video" && (
                <span className="absolute bottom-0.5 left-0.5 text-[9px] bg-black/60 text-white px-1 rounded font-medium">
                  Video
                </span>
              )}
            </div>
          ))}
          {media.length < 3 && (
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={loading || preparando}
              className="w-20 h-20 rounded-xl border-2 border-dashed border-border/50 flex flex-col items-center justify-center text-muted-foreground hover:border-primary/40 hover:text-brand-texto transition-colors disabled:opacity-50"
            >
              <ImagePlus className="w-5 h-5" />
              <span className="text-[10px] mt-0.5">{preparando ? "Preparando…" : "Agregar"}</span>
            </button>
          )}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          className="hidden"
          onChange={handleFileSelect}
        />
      </div>

      <button
        type="submit"
        disabled={loading || preparando || rating === 0}
        className="w-full rounded-md bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
      >
        {loading ? "Enviando..." : "Enviar reseña"}
      </button>
    </form>
  );
}
