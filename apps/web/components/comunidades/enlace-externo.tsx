"use client";

import type { MouseEvent, ReactNode } from "react";
import { Capacitor } from "@capacitor/core";
import { Browser } from "@capacitor/browser";
import { cargaDentroDelWebView } from "@/lib/perfil/abrir-enlace-externo";

interface EnlaceExternoProps {
  href: string;
  children: ReactNode;
  className?: string;
  ariaLabel?: string;
  "data-interaccion-control"?: string;
}

/** El enlace apunta al mismo origen de la app (por ejemplo la imagen del QR). */
function esDelMismoOrigen(href: string): boolean {
  try {
    return new URL(href, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

/**
 * Enlace que sale de la pantalla actual (WhatsApp, Google Calendar, Maps, la
 * imagen del QR).
 *
 * En la web es un <a target="_blank">. En la app nativa sigue la regla que ya
 * usan los enlaces del negocio (components/profile/enlaces-negocio.tsx): solo
 * se abre con @capacitor/browser lo que Android cargaria DENTRO del WebView,
 * sin boton de volver. Son los hosts de Google que casan con *.google.com
 * (cargaDentroDelWebView) y las URL del propio origen de la app. El resto,
 * wa.me incluido, sigue el camino normal: el sistema abre la app del canal
 * (WhatsApp) y no una pestana del navegador.
 */
export function EnlaceExterno({ href, children, className, ariaLabel, "data-interaccion-control": dataInteraccionControl }: EnlaceExternoProps) {
  const abrir = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!Capacitor.isNativePlatform()) return;
    if (!cargaDentroDelWebView(href, Capacitor.getPlatform()) && !esDelMismoOrigen(href)) return;
    e.preventDefault();
    void Browser.open({ url: new URL(href, window.location.href).href }).catch(() => {
      // Si el plugin falla, mejor la pagina en el WebView que nada.
      window.location.assign(href);
    });
  };

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={ariaLabel}
      data-interaccion-control={dataInteraccionControl}
      onClick={abrir}
      className={className}
    >
      {children}
    </a>
  );
}
