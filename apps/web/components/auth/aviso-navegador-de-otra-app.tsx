"use client";

import { useState, useSyncExternalStore } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { Capacitor } from "@capacitor/core";
import { navegadorDeOtraApp } from "@/lib/auth/navegador-de-otra-app";
import { copiarEnlace } from "@/lib/navigation/compartir-enlace";

const CLASE_BOTON =
  "flex min-h-12 w-full items-center justify-center rounded-xl bg-primary px-4 py-3 text-center text-sm font-semibold text-primary-foreground";
const TRES_PUNTOS = "Toca el menú de los tres puntos y elige «Abrir en el navegador».";

const sinCambios = () => () => {};
// La app de VICINO también es un navegador dentro de una app, pero en ella Google sí se abre.
const enEsteAparato = () => (Capacitor.isNativePlatform() ? "" : navigator.userAgent);
const enElServidor = () => "";

/**
 * Para quien tocó un enlace de VICINO dentro de Instagram, Facebook o TikTok: le dice que ahí no puede
 * entrar con Google y cómo abrir esta misma página en su navegador. En cualquier otro lado no pinta nada.
 */
export function AvisoNavegadorDeOtraApp() {
  const otraApp = navegadorDeOtraApp(useSyncExternalStore(sinCambios, enEsteAparato, enElServidor));
  // No de window.location: al cambiar de pantalla, mientras se pinta aún dice la anterior.
  const ruta = usePathname();
  const parametros = useSearchParams();
  const [copia, setCopia] = useState<"copiado" | "fallo" | null>(null);
  if (!otraApp) return null;

  // Siempre el dominio propio, que es el que abre la app de VICINO.
  const pagina = new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "https://vicinomarket.com");
  pagina.pathname = ruta;
  pagina.search = parametros.toString();
  const enIphone = otraApp.sistema === "iphone";

  async function copiar() {
    setCopia(await copiarEnlace(pagina.href));
  }

  return (
    <div className="space-y-3 rounded-xl bg-[color:var(--brand-tint)] p-4 text-left text-sm text-foreground shadow-[inset_0_0_0_1px_var(--brand-tint-strong)]">
      <div role="status" className="space-y-1">
        <p className="font-semibold">Abre VICINO en tu navegador</p>
        <p>
          {otraApp.nombre ? `Estás dentro de ${otraApp.nombre}` : "Estás en el navegador de otra app"} y desde aquí Google no
          deja entrar.
        </p>
        {enIphone && <p>{TRES_PUNTOS} O copia el enlace y pégalo en Safari.</p>}
      </div>

      {enIphone ? (
        <div>
          <button type="button" onClick={copiar} className={CLASE_BOTON}>
            Copiar enlace
          </button>
          {/* Aparte del aviso: si estuviera dentro, el lector de pantalla lo repetiría completo. */}
          <div role="status">
            {copia === "copiado" && <p className="mt-2">Enlace copiado. Ahora pégalo en Safari.</p>}
            {copia === "fallo" && (
              <>
                <p className="mt-2">No se pudo copiar el enlace. Mantén presionada la dirección para copiarla.</p>
                <p className="mt-2 select-all break-all rounded-xl bg-auth-input px-3 py-2.5 text-xs text-auth-text">{pagina.href}</p>
              </>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* Sin nombrar un navegador: si la persona tiene la app de VICINO, se abre en ella. */}
          <a href={`intent://${pagina.host}${pagina.pathname}${pagina.search}#Intent;scheme=https;end`} className={CLASE_BOTON}>
            Abrir en mi navegador
          </a>
          <p className="text-xs text-muted-foreground">¿No se abre? {TRES_PUNTOS}</p>
        </>
      )}
    </div>
  );
}
