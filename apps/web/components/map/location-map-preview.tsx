"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTheme } from "next-themes";
import Link from "@/components/auth/auth-link";
import { ZoneCard } from "@/components/home/zone-card";
import { mapPreviewCache, emptyMapPreview, clearMapPreviews, type MapPreviewInput } from "@/lib/geo/map-preview-cache";
import { resolverRecarga, previewNoDisponible, presupuestoRecargas, type EventoRecarga } from "@/lib/geo/map-preview-recarga";
import { guionMapaTemprano } from "@/lib/geo/mapa-temprano";
import type { GeoPosition } from "@/lib/geo/location-storage";

interface Props {
  initialPosition?: { lat: number; lng: number } | null;
  compact?: boolean;
  href?: string;
  viewerScope?: string;
  /** El servidor ya sabe la zona: el mapa se pide al leer el HTML, no al arrancar la app (mapa-temprano.ts). */
  conLaPagina?: boolean;
}

/** A static preview of the selected zone; only /mapa creates an interactive map. */
export function LocationMapPreview({ initialPosition = null, href = "/mapa", viewerScope = "guest", conLaPagina = false }: Props) {
  const initialKey = JSON.stringify(initialPosition);
  const [override, setOverride] = useState<{ source: string; center: Props["initialPosition"] } | null>(null);
  const center = override?.source === initialKey ? override.center : initialPosition;
  const [attempt, setAttempt] = useState(0);
  const lastAttempt = useRef(0);
  const { resolvedTheme } = useTheme();
  const theme: MapPreviewInput["theme"] = resolvedTheme === "dark" ? "dark" : "light";
  const lat = center?.lat, lng = center?.lng;
  const body = useMemo<MapPreviewInput>(() => ({ center: lat !== undefined && lng !== undefined ? { lat: Number(lat.toFixed(3)), lng: Number(lng.toFixed(3)) } : null, theme }), [lat, lng, theme]);
  const key = JSON.stringify([viewerScope, body]);
  const subscribe = useCallback((listener: () => void) => mapPreviewCache.subscribe(key, listener), [key]);
  const snapshot = useCallback(() => mapPreviewCache.snapshot(key), [key]);
  const image = useSyncExternalStore(subscribe, snapshot, emptyMapPreview);
  useEffect(() => {
    const changed = (event: Event) => {
      const position = (event as CustomEvent<GeoPosition | null>).detail;
      clearMapPreviews(); setOverride({ source: initialKey, center: position ? { lat: position.lat, lng: position.lng } : null }); setAttempt(value => value + 1);
    };
    window.addEventListener("vicino_location_updated", changed);
    // Favorites and catalog changes do not change this base-map image.
    return () => { window.removeEventListener("vicino_location_updated", changed); };
  }, [initialKey]);
  useEffect(() => {
    // Wait for theme hydration to avoid a light request followed by a dark one.
    if (!resolvedTheme) return;
    mapPreviewCache.activateContext(viewerScope, theme);
    const force = attempt !== lastAttempt.current;
    lastAttempt.current = attempt;
    void mapPreviewCache.load(key, body, force).catch(() => {});
  }, [key, body, attempt, resolvedTheme, viewerScope, theme]);

  // La caducidad de 5 min de la cache NO es un fallo: se vuelve a pedir sola con
  // la pagina a la vista, y un fallo real se reintenta una vez al volver. Reglas
  // y presupuesto en map-preview-recarga.ts.
  const status = image.status;
  const reintentoUsadoEn = useRef<string | null>(null);
  useEffect(() => {
    // Mismo guard que la carga: sin tema resuelto la clave aun no es la definitiva.
    if (!resolvedTheme) return;
    if (status === "ready") reintentoUsadoEn.current = null;
    const evaluar = (evento: EventoRecarga) => {
      const motivo = resolverRecarga({
        // El estado VIVO de la cache, no el del render: al volver al inicio con
        // la imagen caducada, el efecto de carga ya la esta pidiendo otra vez.
        status: mapPreviewCache.snapshot(key).status, evento,
        visible: document.visibilityState === "visible",
        online: navigator.onLine,
        reintentoUsado: reintentoUsadoEn.current === key,
      }, presupuestoRecargas);
      if (!motivo) return;
      if (motivo === "reintento") reintentoUsadoEn.current = key;
      // Caducada: sin forzar, asi otra instancia con la misma clave comparte la
      // peticion. Reintento: forzado, porque la cache recuerda el fallo.
      void mapPreviewCache.load(key, body, motivo === "reintento").catch(() => {});
    };
    evaluar("estado");
    const volver = () => evaluar("volver"), red = () => evaluar("red");
    // "resume" lo dispara Capacitor en document al volver a la app; en Android el
    // WebView no se pausa (KeepRunning) y el TTL puede vencer en segundo plano.
    document.addEventListener("visibilitychange", volver);
    document.addEventListener("resume", volver);
    window.addEventListener("focus", volver);
    window.addEventListener("online", red);
    return () => {
      document.removeEventListener("visibilitychange", volver);
      document.removeEventListener("resume", volver);
      window.removeEventListener("focus", volver);
      window.removeEventListener("online", red);
    };
  }, [status, key, body, resolvedTheme]);

  const unavailable = previewNoDisponible(status, presupuestoRecargas.restantes());
  return (
    <section aria-label={center ? "Vista previa de tu zona" : "Vista previa de Puebla"} className="relative">
      <Link href={href} prefetch={false} aria-label="Ver publicaciones en el mapa"
        className="relative block aspect-video w-full rounded-3xl focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[color:var(--fg)]">
        {/* Keep the provider's complete 16:9 image, including its attribution. */}
        {/* Siempre montada: si el guion ya la pinto, React sigue con ese mismo elemento y no parpadea. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={image.url ?? undefined} hidden={!image.url} suppressHydrationWarning alt={center ? "Mapa de la ubicación elegida" : "Mapa de Puebla y sus alrededores"} width={640} height={360} className="block h-auto w-full rounded-3xl" />
        {!image.url && (
          <div suppressHydrationWarning className="absolute inset-0 rounded-3xl bg-[color:var(--card-2)] text-[color:var(--fg)]">
            <p role="status" className="absolute inset-x-4 top-1/2 -translate-y-1/2 text-center text-sm">
            {unavailable ? "Vista previa no disponible" : center ? "Cargando tu zona…" : "Puebla"}
            </p>
          </div>
        )}
      </Link>
      {/* Pegado al enlace: el guion busca ahi la imagen. En el navegador React no ejecuta guiones, y con otro tipo tampoco avisa. */}
      {conLaPagina && <script type={typeof window === "undefined" ? "text/javascript" : "text/plain"} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: guionMapaTemprano(body.center) }} />}
      {/* Flota sobre el mapa: vidrio de glisse (spec Liquid Glass, elemento 4). */}
      <div className="absolute left-3 top-3"><ZoneCard hayUbicacionEnServidor={!!center} positionOverride={center ?? null} resolveName={false} superficie="vidrio" /></div>
      {unavailable && <button type="button" onClick={() => { presupuestoRecargas.reponer(); setAttempt(value => value + 1); }} className="discovery-control absolute right-3 bottom-3 px-4 text-sm">Reintentar</button>}
    </section>
  );
}
