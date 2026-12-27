"use client";

import { useEffect, useRef, useState } from "react";
import type { DocumentoLegal } from "@vicino/shared";
import { ScrollText } from "lucide-react";
import { sinTocarLoDeAbajo } from "@/components/offline-detector";
import { conTope } from "@/lib/auth/con-tope";
import { cn } from "@/lib/utils";
import type { AvisoLegal } from "./banner-cambio-legal";
import type { ConfirmarEnPantalla } from "./confirmar-en-pantalla";

/** La base cambia en punto: preguntarle un instante antes no sirve. */
const MARGEN_MS = 2_000;
/** Si contesta que todavía no, o no contesta. Cada vez se espera el doble. */
const REINTENTO_MS = 60_000;
/** Lo más que se espera sin volver a mirar la hora: un reloj de 30 días no lo aguanta setTimeout. */
const REPASO_MS = 15 * 60_000;

/** Lo que contesta /api/session/legal. */
interface EstadoLegal {
  vigentes: Record<DocumentoLegal, string>;
  cambiaron: DocumentoLegal[];
}

async function leerEstado(): Promise<EstadoLegal | null> {
  try {
    const respuesta = await conTope(fetch("/api/session/legal", { cache: "no-store" }));
    return respuesta.ok ? ((await respuesta.json()) as EstadoLegal) : null;
  } catch {
    // Sin red o a medias: se vuelve a preguntar. Lo que falle en el servidor lo reporta él.
    return null;
  }
}

function queCambio(cambiaron: DocumentoLegal[]): string {
  if (cambiaron.length > 1) return "Cambiaron los Términos y el Aviso de Privacidad";
  return cambiaron[0] === "aviso" ? "Cambió el Aviso de Privacidad" : "Cambiaron los Términos y Condiciones";
}

const faltaPara = (aviso: AvisoLegal) => Date.parse(aviso.vigente_desde) + MARGEN_MS - Date.now();

/**
 * Para la pantalla que se quedó abierta mientras cambiaba un documento.
 *
 * Al entrar a cualquier página, el cambio ya se pide en /confirmar-cuenta. Pero quien
 * estaba escribiendo no ha entrado a ninguna, y al guardar se le desviaría allá sin
 * guardar nada. Aquí confirma sin salir, y sigue donde iba.
 *
 * El reloj del teléfono solo dice cuándo preguntar: si el cambio ya vale lo contesta la base.
 */
export function CambioLegalEnPantalla({ userId, avisos }: { userId: string; avisos: AvisoLegal[] }) {
  // La ventana se baja antes de avisar: si fallara al abrirla, se caería la pantalla entera.
  const [cambio, setCambio] = useState<(EstadoLegal & { Ventana: typeof ConfirmarEnPantalla }) | null>(null);
  const [abierta, setAbierta] = useState(false);
  const botonRevisar = useRef<HTMLButtonElement>(null);
  /** El campo donde estaba escribiendo cuando salió el aviso: al confirmar vuelve ahí. */
  const campoDeAntes = useRef<Element | null>(null);

  useEffect(() => {
    if (cambio) return;
    let montado = true;
    let preguntando = false;
    let espera = REINTENTO_MS;
    let porValer = avisos;
    let reloj: ReturnType<typeof setTimeout> | undefined;

    function programar() {
      clearTimeout(reloj);
      if (porValer.length === 0) return;
      const falta = Math.min(...porValer.map(faltaPara));
      reloj = setTimeout(revisar, Math.min(falta > 0 ? falta : espera, REPASO_MS));
    }

    async function revisar() {
      // Escondida no pregunta: al volver a verse se revisa otra vez.
      if (preguntando || document.visibilityState === "hidden") return;
      if (porValer.some((aviso) => faltaPara(aviso) <= 0)) {
        preguntando = true;
        const estado = await leerEstado();
        const ventana = estado?.cambiaron.length ? await import("./confirmar-en-pantalla").catch(() => null) : null;
        preguntando = false;
        if (!montado) return;
        if (estado && ventana) {
          campoDeAntes.current = document.activeElement;
          setCambio({ ...estado, Ventana: ventana.ConfirmarEnPantalla });
          return;
        }
        // El que ya vale y no hay que pedir se deja en paz: ya lo confirmó, quizá en otra pestaña.
        if (estado?.cambiaron.length === 0) {
          porValer = porValer.filter((aviso) => estado.vigentes[aviso.documento as DocumentoLegal] !== aviso.version);
        }
        espera = Math.min(espera * 2, REPASO_MS);
      }
      programar();
    }

    const alVolver = () => void revisar();
    document.addEventListener("visibilitychange", alVolver);
    programar();
    return () => {
      montado = false;
      clearTimeout(reloj);
      document.removeEventListener("visibilitychange", alVolver);
    };
  }, [avisos, cambio]);

  const titulo = cambio ? queCambio(cambio.cambiaron) : "";

  function terminar() {
    setAbierta(false);
    setCambio(null);
  }

  /**
   * Con el aviso puesto pudo cambiar también el otro documento, y la base solo recibe las
   * versiones de hoy. Se leen otra vez aquí porque recargar borraría lo escrito.
   */
  async function ponerAlDia() {
    const estado = await leerEstado();
    if (estado?.cambiaron.length === 0) terminar();
    else if (estado) setCambio((antes) => antes && { ...antes, ...estado });
  }

  function devolverFoco() {
    const adonde = botonRevisar.current ?? campoDeAntes.current;
    if (adonde instanceof HTMLElement) adonde.focus({ preventScroll: true });
  }

  return (
    <>
      {/* Está puesta desde antes, vacía: un lector de pantalla lee lo que llega a una zona que ya
          conoce. Con la ventana abierta no se ve pero sigue: al cerrarla, el foco vuelve a «Revisar». */}
      <div
        role="status"
        aria-live="polite"
        className={cn("pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+0.5rem)] z-[9998] flex justify-center px-2", abierta && "invisible")}
      >
        {cambio && (
          <div
            ref={sinTocarLoDeAbajo}
            className="pointer-events-auto flex items-center gap-2 rounded-2xl border border-border bg-card pl-3 text-sm text-foreground shadow-lg"
          >
            <ScrollText className="h-4 w-4 shrink-0 text-brand-texto" aria-hidden="true" />
            <span className="py-2">{titulo}</span>
            <button
              ref={botonRevisar}
              type="button"
              onClick={() => {
                setAbierta(true);
                void ponerAlDia();
              }}
              className="min-h-11 shrink-0 rounded-2xl px-3 font-semibold text-brand-texto"
            >
              Revisar
            </button>
          </div>
        )}
      </div>
      {cambio && abierta && (
        <cambio.Ventana
          userId={userId}
          titulo={titulo}
          vigentes={cambio.vigentes}
          ponerAlDia={ponerAlDia}
          devolverFoco={devolverFoco}
          alCerrar={() => setAbierta(false)}
          alConfirmar={terminar}
        />
      )}
    </>
  );
}
