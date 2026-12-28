"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { WifiOff, RefreshCw } from "lucide-react";
import { hayConexion } from "@/lib/hay-conexion";

/** Mientras se ve el aviso: el telefono no siempre dice que la red volvio. */
const REPASO_MS = 10_000;

/** Tocar el aviso no es tocar fuera: ni cierra la hoja abierta ni quita el cursor de donde se escribe. */
export function sinTocarLoDeAbajo(aviso: HTMLElement | null) {
  aviso?.addEventListener("pointerdown", (evento) => evento.stopPropagation());
  aviso?.addEventListener("mousedown", (evento) => { evento.stopPropagation(); evento.preventDefault(); });
}

/**
 * Avisa que no hay red sin tapar lo que se esta haciendo ni recargar: recargar borra lo escrito y,
 * sin red, deja a la persona en la pagina de error. La pantalla completa queda para la pagina que se
 * quedo a medias al cargar, que si hay que volver a pedir.
 *
 * Lo que dicen el navegador y el telefono (Capacitor Network) solo es la señal para comprobarlo: los dos se equivocan.
 */
export function OfflineDetector() {
  const [sinRed, setSinRed] = useState<"aviso" | "pantalla" | null>(null);
  const [revisando, setRevisando] = useState(false);
  const [insistio, setInsistio] = useState(false);
  const ultima = useRef(0);

  const revisar = useCallback(async () => {
    const esta = ++ultima.current;
    // Se mira ahora: al cortarse la red, el navegador da por terminada la pagina que venia llegando.
    const aMedias = document.readyState === "loading";
    const hay = await hayConexion();
    if (esta !== ultima.current) return hay;
    setSinRed((antes) => (hay ? null : antes ?? (aMedias ? "pantalla" : "aviso")));
    if (hay) setInsistio(false);
    return hay;
  }, []);

  useEffect(() => {
    let montado = true;
    let quitar = () => {};
    const comprobar = () => { if (montado) void revisar(); };
    if (!navigator.onLine) comprobar();
    window.addEventListener("offline", comprobar);
    window.addEventListener("online", comprobar);

    // Use Capacitor Network plugin if available
    (async () => {
      try {
        const { Capacitor } = await import("@capacitor/core");
        if (!Capacitor.isNativePlatform()) return;
        const { Network } = await import("@capacitor/network");
        const oyente = await Network.addListener("networkStatusChange", comprobar);
        quitar = () => void oyente.remove();
        if (!montado) return quitar();
        if (!(await Network.getStatus()).connected) comprobar();
      } catch {}
    })();

    return () => {
      montado = false;
      quitar();
      window.removeEventListener("offline", comprobar);
      window.removeEventListener("online", comprobar);
    };
  }, [revisar]);

  useEffect(() => {
    if (!sinRed) return;
    const repaso = setInterval(() => { if (document.visibilityState !== "hidden") void revisar(); }, REPASO_MS);
    return () => clearInterval(repaso);
  }, [sinRed, revisar]);

  if (!sinRed) return null;

  async function reintentar() {
    if (revisando) return;
    setRevisando(true);
    const hay = await revisar();
    setRevisando(false);
    if (!hay) setInsistio(true);
    else if (sinRed === "pantalla") window.location.reload();
  }

  if (sinRed === "aviso") {
    return (
      <div className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+0.5rem)] z-[9999] flex justify-center">
        <div
          ref={sinTocarLoDeAbajo}
          role="status"
          aria-live="polite"
          className="pointer-events-auto flex items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-card pl-3 text-sm text-foreground shadow-lg"
        >
          <WifiOff className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          {insistio ? "Sigues sin conexión" : "Sin conexión"}
          <button
            type="button"
            onClick={reintentar}
            disabled={revisando}
            className="min-h-11 rounded-full px-3 font-semibold text-brand-texto disabled:opacity-60"
          >
            {revisando ? "Revisando…" : "Reintentar"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-[9999] bg-background flex flex-col items-center justify-center p-6 text-center">
      <WifiOff className="w-16 h-16 text-muted-foreground mb-6" aria-hidden="true" />
      <h2 className="text-2xl font-heading font-bold mb-2">{insistio ? "Sigues sin conexión" : "Sin conexión"}</h2>
      <p className="text-muted-foreground mb-6 max-w-sm">
        VICINO necesita conexión a internet para funcionar. Verifica tu conexión y vuelve a intentar.
      </p>
      <button
        type="button"
        onClick={reintentar}
        disabled={revisando}
        className="flex items-center gap-2 px-6 py-3 rounded-xl bg-primary text-primary-foreground hover:bg-primary/90 transition-colors font-medium disabled:opacity-60"
      >
        <RefreshCw className="w-5 h-5" aria-hidden="true" />
        {revisando ? "Revisando…" : "Reintentar"}
      </button>
    </div>
  );
}
