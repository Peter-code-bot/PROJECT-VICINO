"use client";

import { useEffect, useState } from "react";
import { useTheme } from "next-themes";
import { MapPin, Navigation } from "lucide-react";
import { MAP_AREA } from "@vicino/shared";
import { enlaceComoLlegar } from "@/lib/comunidades/eventos/como-llegar";
import { EnlaceExterno } from "../enlace-externo";
import { CLASE_BOTON_EVENTO } from "./estilos";

interface EventoMapaProps {
  lat: number;
  lng: number;
}

/** Imagen ya bajada, marcada con la clave de lo que se pidio (punto, tema, intento). */
interface ImagenMapa {
  clave: string;
  url: string;
}

/** /api/map-preview solo pinta Mexico (MAP_AREA): fuera de ahi, sin mapa y sin pedirlo. */
function dentroDelMapa(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= MAP_AREA.south &&
    lat <= MAP_AREA.north &&
    lng >= MAP_AREA.west &&
    lng <= MAP_AREA.east
  );
}

/**
 * Mapa chico del lugar con "Cómo llegar".
 *
 * Usa el POST /api/map-preview del inicio, pero con su propia peticion y no
 * con mapPreviewCache: esa cache es la de "tu zona" del inicio y limpiarla o
 * llenarla desde aqui le cambiaria la imagen. La foto que devuelve la ruta
 * esta centrada en el punto, asi que el pin va en el centro.
 *
 * Espera al tema resuelto (igual que location-map-preview) para no pedir una
 * imagen clara y luego una oscura. El servidor y el primer render del cliente
 * pintan lo mismo: el hueco del mapa.
 */
export function EventoMapa({ lat, lng }: EventoMapaProps) {
  const { resolvedTheme } = useTheme();
  const tema = resolvedTheme === "dark" ? "dark" : "light";
  const conMapa = dentroDelMapa(lat, lng);
  const [intento, setIntento] = useState(0);
  const [imagen, setImagen] = useState<ImagenMapa | null>(null);
  const [fallida, setFallida] = useState<string | null>(null);
  const clave = `${lat},${lng},${tema},${intento}`;

  useEffect(() => {
    if (!conMapa || !resolvedTheme) return;
    const control = new AbortController();
    let creada: string | null = null;
    void (async () => {
      try {
        const r = await fetch("/api/map-preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ center: { lat, lng }, theme: tema }),
          signal: control.signal,
        });
        if (!r.ok || !(r.headers.get("content-type") ?? "").startsWith("image/png")) throw new Error("Mapa no disponible");
        const blob = await r.blob();
        if (control.signal.aborted) return;
        creada = URL.createObjectURL(blob);
        setImagen({ clave, url: creada });
      } catch {
        if (!control.signal.aborted) setFallida(clave);
      }
    })();
    return () => {
      control.abort();
      if (creada) URL.revokeObjectURL(creada);
    };
  }, [clave, conMapa, resolvedTheme, lat, lng, tema]);

  const url = imagen?.clave === clave ? imagen.url : null;
  const fallo = fallida === clave;

  return (
    <div className="space-y-2">
      {conMapa && (
        <div className="relative aspect-video w-full overflow-hidden rounded-2xl bg-[color:var(--card-2)] shadow-[inset_0_0_0_1px_var(--border)]">
          {url ? (
            <>
              {/* Imagen completa del proveedor, con su atribucion. Blob local: no pasa por next/image. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={url} alt="Mapa del lugar del evento" width={640} height={360} className="block h-full w-full object-cover" />
              <MapPin
                aria-hidden="true"
                className="absolute left-1/2 top-1/2 h-8 w-8 -translate-x-1/2 -translate-y-full fill-brand text-white drop-shadow-md"
              />
            </>
          ) : (
            <div role="status" className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center text-sm text-[color:var(--fg-muted)]">
              {fallo ? (
                <>
                  <span>Vista previa no disponible</span>
                  <button
                    type="button"
                    onClick={() => setIntento((n) => n + 1)}
                    className="font-semibold text-[color:var(--brand-hi)] hover:underline"
                  >
                    Reintentar
                  </button>
                </>
              ) : (
                <span>Cargando mapa…</span>
              )}
            </div>
          )}
        </div>
      )}
      <EnlaceExterno href={enlaceComoLlegar({ lat, lng, nombre: "", direccion: null })} data-interaccion-control="como_llegar_evento" className={CLASE_BOTON_EVENTO}>
        <Navigation className="h-4 w-4" aria-hidden="true" />
        Cómo llegar
      </EnlaceExterno>
    </div>
  );
}
