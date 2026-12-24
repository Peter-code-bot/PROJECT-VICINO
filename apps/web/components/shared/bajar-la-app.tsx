"use client";

import { useSyncExternalStore } from "react";
import { Capacitor } from "@capacitor/core";
import { tiendasPara, type Tienda } from "@/lib/navigation/tiendas";
import { cn } from "@/lib/utils";

const NINGUNA: readonly Tienda[] = [];
const sinCambios = () => () => {};
const enEsteAparato = () => (Capacitor.isNativePlatform() ? NINGUNA : tiendasPara(navigator.userAgent));
// La app recibe la misma página: hasta saber dónde está, no se pinta ninguna.
const enElServidor = () => NINGUNA;

/**
 * Dónde se baja la app, para quien está en el navegador. Dentro de la app no pinta nada, tampoco el
 * texto: ya la tiene, y Apple no acepta que una app de iPhone nombre otra tienda.
 */
export function BajarLaApp({ texto, className }: { texto?: string; className?: string }) {
  const tiendas = useSyncExternalStore(sinCambios, enEsteAparato, enElServidor);
  if (tiendas.length === 0) return null;
  return (
    <div className={cn("text-sm", className)}>
      {texto && <p className="text-balance text-[color:var(--fg-muted)]">{texto}</p>}
      <div className="flex flex-wrap gap-x-5">
        {tiendas.map((tienda) => (
          <a
            key={tienda.href}
            href={tienda.href}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center font-semibold text-brand-texto underline underline-offset-4"
          >
            {tienda.texto}
          </a>
        ))}
      </div>
    </div>
  );
}
