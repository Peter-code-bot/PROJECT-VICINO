"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { avisarError } from "@/lib/avisar-error";
import { respondToReview } from "./actions";

const BOTON_DE_TEXTO = "min-h-11 min-w-11 text-xs";

export function RespondForm({ reviewId, respuestaActual }: { reviewId: string; respuestaActual: string | null }) {
  const [open, setOpen] = useState(false);
  // Al cerrar la caja, el foco vuelve al boton que la abrio. Al cargar la pagina no se mueve.
  const [seAbrio, setSeAbrio] = useState(false);
  const [respuesta, setRespuesta] = useState("");
  const [loading, setLoading] = useState(false);
  // Lo guardado se enseña sin esperar a que la pagina se refresque. En cuanto el servidor trae otra se suelta:
  // si no, reapareceria al volver la de antes, corregida desde otro telefono.
  const [guardada, setGuardada] = useState<{ sobre: string | null; texto: string } | null>(null);
  if (guardada && guardada.sobre !== respuestaActual) setGuardada(null);
  const enviando = useRef(false);
  const router = useRouter();
  const publicada = guardada?.sobre === respuestaActual ? guardada.texto : respuestaActual;

  function abrir() {
    if (publicada) setRespuesta(publicada);
    setSeAbrio(true);
    setOpen(true);
  }

  if (!open) {
    return publicada ? (
      <div className="ml-4 pl-3 border-l border-[color:var(--border)] text-sm">
        <span className="font-medium">Tu respuesta:</span>{" "}
        <span className="text-[color:var(--fg-muted)] whitespace-pre-wrap break-words">{publicada}</span>
        <button
          type="button"
          autoFocus={seAbrio}
          onClick={abrir}
          className={`${BOTON_DE_TEXTO} block text-left text-brand-texto hover:underline`}
        >
          Editar
        </button>
      </div>
    ) : (
      <button
        type="button"
        autoFocus={seAbrio}
        onClick={abrir}
        className={`${BOTON_DE_TEXTO} text-left text-brand-texto hover:underline`}
      >
        Responder
      </button>
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const texto = respuesta.trim();
    if (!texto || enviando.current) return;
    enviando.current = true;
    setLoading(true);
    try {
      const res = await respondToReview(reviewId, texto);
      // Antes se descartaba el retorno y el formulario se cerraba igual: sesion
      // expirada, limite de escritura, texto invalido o un UPDATE de 0 filas
      // pasaban como exito y el vendedor creia publicada una respuesta que no
      // existia. En el fallo dejamos el formulario abierto y el texto intacto
      // para que pueda reintentar sin volver a escribirlo.
      if ("error" in res) {
        avisarError(res.error ?? "No se pudo publicar tu respuesta. Intenta de nuevo.");
        return;
      }
      toast.success(publicada ? "Respuesta actualizada" : "Respuesta publicada");
      setGuardada({ sobre: respuestaActual, texto });
      setRespuesta("");
      setOpen(false);
      router.refresh();
    } catch {
      // Se corto la red: pudo guardarse y perderse solo la contestacion. No se refresca:
      // sin red, router.refresh() recarga la pagina entera y borra lo escrito.
      toast.error("No sabemos si tu respuesta se guardó. Revisa tu conexión e inténtalo otra vez.");
    } finally {
      enviando.current = false;
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-wrap gap-2 mt-2 min-w-0">
      <textarea
        autoFocus
        value={respuesta}
        onChange={(e) => setRespuesta(e.target.value)}
        aria-label="Tu respuesta"
        placeholder="Tu respuesta..."
        maxLength={1000}
        rows={3}
        className="min-w-0 basis-full resize-none rounded-[var(--r-lg)] border border-[color:var(--border)] bg-[color:var(--card-2)] px-3 py-2 text-sm text-[color:var(--fg)] placeholder:text-[color:var(--fg-dim)] outline-none focus:shadow-[inset_0_0_0_1px_var(--brand-tint-strong)]"
      />
      <button
        type="submit"
        disabled={loading || !respuesta.trim()}
        className="rounded-[var(--r-pill)] bg-[color:var(--brand)] min-h-11 px-4 text-xs text-white hover:bg-[color:var(--brand-dark)] disabled:opacity-50 shrink-0 whitespace-nowrap"
      >
        {loading ? "..." : publicada ? "Guardar" : "Enviar"}
      </button>
      <button
        type="button"
        onClick={() => setOpen(false)}
        disabled={loading}
        className={`${BOTON_DE_TEXTO} text-[color:var(--fg-muted)] hover:text-[color:var(--fg)] disabled:opacity-50 shrink-0 whitespace-nowrap`}
      >
        Cancelar
      </button>
    </form>
  );
}
