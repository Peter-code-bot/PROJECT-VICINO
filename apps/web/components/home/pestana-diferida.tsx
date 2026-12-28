"use client";

import { startTransition, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { toast } from "sonner";
import { reportarError } from "@/lib/observability/reportar";

type Bajar<P> = () => Promise<ComponentType<P>>;

/** Baja el código de una pestaña. Nunca falla: si no llegó, lo dice `yaLlego`. */
export interface Descarga<T = unknown> {
  (): Promise<T>;
  yaLlego: () => boolean;
}

/**
 * Lo que recibe `dynamic` para bajar una pestaña. Si el archivo no llega, en su lugar queda un aviso con «Reintentar».
 *
 * React guarda el primer fallo de una pieza diferida y ya no la vuelve a pedir: sin señal un instante, la página
 * entera se cambiaba por la de error.
 *
 * Fuera de Inicio, `aviso` es lo que se dice en su lugar y `action` de dónde es el reporte.
 */
export function bajarPestana<P extends object>(
  bajar: Bajar<P>,
  { aviso = "No pudimos abrir esta pestaña. Revisa tu conexión e intenta de nuevo.", action = "inicio" } = {},
): Descarga<ComponentType<P>> {
  let Llegada: ComponentType<P> | null = null;
  let enCamino: Promise<ComponentType<P>> | null = null;
  const avisos = new Set<() => void>();
  const yaLlego = () => Llegada !== null;
  const suscribir = (avisar: () => void) => {
    avisos.add(avisar);
    return () => { avisos.delete(avisar); };
  };

  // Safari se queda con la descarga adelantada que falló y ya no vuelve a pedir ese archivo: un fetch se la hace soltar.
  const otraVez = async (error: unknown): Promise<ComponentType<P>> => {
    const archivo = (error as { request?: string } | null)?.request;
    if (!archivo) throw error;
    await fetch(archivo).catch(() => { throw error; });
    return bajar();
  };

  // La piden varios a la vez (quien toca la pestaña y quien la pinta): es una descarga y, si falla, un reporte.
  const pedir: Bajar<P> = () => enCamino ??= bajar().catch(otraVez).then((pieza) => {
    Llegada = pieza;
    avisos.forEach((avisar) => avisar());
    return pieza;
  }, (error: unknown) => {
    enCamino = null;
    reportarError(error, { tags: { action, step: "codigo_de_pestana" }, level: "warning" });
    return NoLlego;
  });

  function NoLlego(props: P) {
    // Puede llegar sin tocar «Reintentar»: basta con volver a tocar la pestaña.
    const llego = useSyncExternalStore(suscribir, yaLlego, yaLlego);
    const [bajando, setBajando] = useState(false);

    async function reintentar() {
      setBajando(true);
      await pedir();
      setBajando(false);
    }

    if (llego && Llegada) return <Llegada {...props} />;
    return (
      <div role="alert" className="px-4 py-6 text-sm text-fg">
        <p>{aviso}</p>
        {/* Sin `disabled`: le quitaría el foco a quien usa teclado o lector de pantalla. */}
        <button type="button" aria-disabled={bajando} className="mt-2 min-h-11 underline underline-offset-4" onClick={reintentar}>
          {bajando ? "Reintentando…" : "Reintentar"}
        </button>
      </div>
    );
  }

  return Object.assign(pedir, { yaLlego });
}

/** El mismo elemento en la otra copia: igual en lo que lo distingue y en el mismo lugar entre sus iguales. */
function elMismo(uno: Element, copia: Element, otraCopia: Element): Element | undefined {
  const iguales = (donde: Element) => [...donde.getElementsByTagName(uno.tagName)].filter((otro) =>
    otro.className === uno.className && otro.getAttribute("href") === uno.getAttribute("href"));
  return iguales(otraCopia)[iguales(copia).indexOf(uno)];
}

/** Apunta lo que la persona ya movió en el HTML (un carril de lado, el foco) y devuelve cómo dejarlo igual en la viva. */
function loQueSeMovio(html: Element): (viva: Element) => void {
  const foco = html.contains(document.activeElement) ? document.activeElement : null;
  const carriles = [...html.querySelectorAll("*")].flatMap((carril) => carril.scrollLeft ? [{ carril, corrido: carril.scrollLeft }] : []);
  return (viva) => {
    for (const { carril, corrido } of carriles) elMismo(carril, html, viva)?.scrollTo({ left: corrido, behavior: "instant" });
    const conFoco = foco && elMismo(foco, html, viva);
    if (conFoco instanceof HTMLElement) conFoco.focus({ preventScroll: true });
  };
}

const GESTOS = ["touchstart", "touchmove", "touchend", "touchcancel"] as const;
/** Con el `__html` vacío, y siempre el mismo, React no toca lo que ya hay dentro. */
const COMO_LLEGO = { __html: "" };

interface PestanaDelServidorProps {
  bajar?: Descarga;
  children: ReactNode;
}

/**
 * La pestaña con la que se abrió la página, que ya viene pintada en el HTML: se queda como llegó hasta tener su código.
 *
 * Si React se detuviera a esperarlo, cualquier cambio de más arriba (el tema del teléfono, los avisos sin leer) lo
 * hacía tirar lo pintado y enseñar el esqueleto. Y mientras tanto no respondía ninguna pestaña.
 *
 * No alcanza a cuidar el archivo de Inicio: si ese llega después que el resto, con el teléfono en oscuro sí se ve
 * un momento el esqueleto, y en Safari la página regresa arriba.
 */
export function PestanaDelServidor({ bajar, children }: PestanaDelServidorProps) {
  const [viva, setViva] = useState(typeof window === "undefined");
  const dejarIgual = useRef<((viva: Element) => void) | null>(null);

  useEffect(() => {
    if (viva || !bajar) return;
    let puesta = true;
    let dedos = 0;
    let aviso: string | number | undefined;

    // Con un dedo en la pantalla se espera: quitar lo que toca deja el gesto a medias.
    const responder = () => { if (puesta && !dedos && bajar.yaLlego()) startTransition(() => setViva(true)); };
    const alTocar = ({ touches }: TouchEvent) => {
      dedos = touches.length;
      if (!dedos) setTimeout(responder);
    };
    const traer = async () => {
      await bajar();
      if (!puesta || bajar.yaLlego()) return responder();
      aviso = toast.error("Esta pestaña no terminó de cargar. Revisa tu conexión e intenta de nuevo.", {
        duration: Infinity,
        action: { label: "Reintentar", onClick: () => void traer() },
      });
    };

    for (const gesto of GESTOS) window.addEventListener(gesto, alTocar, { capture: true, passive: true });
    void traer();
    return () => {
      puesta = false;
      for (const gesto of GESTOS) window.removeEventListener(gesto, alTocar, { capture: true });
      if (aviso !== undefined) toast.dismiss(aviso);
    };
  }, [viva, bajar]);

  // React limpia un ref antes de sacar su elemento de la página: ahí todavía se lee lo que se movió.
  const html = useCallback((caja: Element | null) => () => { if (caja) dejarIgual.current = loQueSeMovio(caja); }, []);
  const conCodigo = useCallback((caja: Element | null) => {
    if (caja) dejarIgual.current?.(caja);
    dejarIgual.current = null;
  }, []);

  return viva
    ? <div key="viva" ref={conCodigo}>{children}</div>
    : <div key="html" ref={html} suppressHydrationWarning dangerouslySetInnerHTML={COMO_LLEGO} />;
}
