"use client";

import { useState, useEffect, useCallback, useRef, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { Search, MapPin, Loader2, X } from "lucide-react";
import {
  searchLocations,
  resolveLocationCoordinates,
  type LocationSearchResult,
} from "@/lib/geo/location-search";
import { useReglaCobertura } from "@/lib/geo/cobertura";
import { dentroDeCobertura } from "@/lib/geo/cobertura-regla";
import { useMapKit } from "@/hooks/use-mapkit";
import { bajarPestana } from "@/components/home/pestana-diferida";
import { reverseGeocodeWithApple } from "@/lib/geo/apple-geocoder";
import { publicLocationLabel, PUBLIC_LOCATION_FALLBACK } from "@vicino/shared";
import {
  centroAproximado,
  radioVistaPreviaKm,
  textoTamanoAproximado,
  type DecimalesRejilla,
  type PrecisionUbicacion,
} from "@/lib/geo/ubicacion-publica";

const bajarMapa = bajarPestana(() => import("./apple-map-container").then((m) => m.default), {
  aviso: "No pudimos cargar el mapa. Revisa tu conexión e intenta de nuevo, o busca tu dirección arriba.",
  action: "elegir_ubicacion",
});
const AppleMapContainer = dynamic(() => bajarMapa().then((Mapa) => ({ default: Mapa })), {
  ssr: false,
  loading: () => (
    <div className="flex h-[250px] items-center justify-center rounded-xl bg-[color:var(--card-2)]">
      <Loader2 className="h-5 w-5 animate-spin text-brand-texto" />
    </div>
  ),
});

export interface LocationSelection { lat: number; lng: number; address: string }

// Encuadre de Puebla y Cholula; nunca representa una selección del vendedor.
const PUEBLA_OVERVIEW: [number, number] = [19.0414, -98.25];

interface LocationPickerProps {
  onChange: (value: LocationSelection | null) => void;
  onRadiusChange?: (km: number) => void;
  placeholder?: string;
  allowGeolocation?: boolean;
  initialLat?: number;
  initialLng?: number;
  initialRadius?: number;
  showRadiusControl?: boolean;
  /** The selected point remains visible when the delivery-circle preview is hidden. */
  showRadiusPreview?: boolean;
  showMapInitially?: boolean;
  /**
   * GEO-PUB-EXACT (formulario de vender). Con precision, la etiqueta que se
   * emite depende del modo (exacta: la direccion; aproximada: colonia y
   * ciudad, nunca calle ni numero) y el mapa dibuja la vista previa de lo que
   * veran los compradores. Sin ella, todo como antes (comunidades, solicitudes).
   */
  precision?: PrecisionUbicacion;
  decimalesAproximada?: DecimalesRejilla;
  /** Etiqueta guardada al editar: es la detallada del punto inicial. */
  initialAddress?: string;
  /** Se pinta entre el buscador y el mapa (el interruptor de precision). */
  controlEntreBuscadorYMapa?: ReactNode;
}

/** Las dos etiquetas de la seleccion actual; se publica una u otra segun el modo. */
interface Etiquetas { detallada: string; zona: string | null }
function etiquetaPara(etiquetas: Etiquetas | null, precision: PrecisionUbicacion | undefined): string {
  if (!etiquetas) return PUBLIC_LOCATION_FALLBACK;
  if (precision !== "aproximada") return etiquetas.detallada;
  return etiquetas.zona || PUBLIC_LOCATION_FALLBACK;
}

export default function LocationPicker({
  onChange,
  placeholder = "Busca una dirección o localidad…",
  allowGeolocation = false,
  onRadiusChange,
  initialLat,
  initialLng,
  initialRadius = 5,
  showRadiusControl = true,
  showRadiusPreview = true,
  showMapInitially = false,
  precision,
  decimalesAproximada = 2,
  initialAddress,
  controlEntreBuscadorYMapa,
}: LocationPickerProps) {
  const mapkit = useMapKit();
  const cobertura = useReglaCobertura();
  const hasInitial = initialLat !== undefined && initialLng !== undefined && Number.isFinite(initialLat) && Number.isFinite(initialLng);
  const [position, setPosition] = useState<[number, number] | null>(
    hasInitial ? [initialLat, initialLng] : null
  );
  const [radius, setRadius] = useState(initialRadius);
  // El pin sigue la selección; el encuadre solo cambia con búsqueda o GPS.
  const [view, setView] = useState<[number, number]>(position ?? PUEBLA_OVERVIEW);
  const [viewZoom, setViewZoom] = useState(!hasInitial && showMapInitially ? 11 : 14);
  const [searchQuery, setSearchQuery] = useState("");
  const [suggestions, setSuggestions] = useState<LocationSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [outOfCoverage, setOutOfCoverage] = useState(false);
  const [outsideMexico, setOutsideMexico] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  const [showMap, setShowMap] = useState(hasInitial);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inversaRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inversaAbortRef = useRef<AbortController | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const searchSeqRef = useRef<number>(0);

  // La seleccion inicial (al editar) trae su etiqueta guardada; su zona se
  // pide solo si el vendedor pasa a aproximada.
  const etiquetasRef = useRef<Etiquetas | null>(hasInitial ? { detallada: initialAddress?.trim() || PUBLIC_LOCATION_FALLBACK, zona: null } : null);
  const precisionRef = useRef(precision);
  const zonaAbortRef = useRef<AbortController | null>(null);

  const [gpsPending, setGpsPending] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const cancelPending = useCallback(() => {
    searchSeqRef.current++;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (inversaRef.current) clearTimeout(inversaRef.current);
    searchAbortRef.current?.abort();
    inversaAbortRef.current?.abort();
    setGpsPending(false);
    setSearching(false);
    setSuggestions([]);
  }, []);

  const handleDrag = useCallback(
    (lat: number, lng: number) => {
      cancelPending();
      if (!dentroDeCobertura({ lat, lng }, cobertura)) {
        setLocationError("Ese punto está fuera de la cobertura de VICINO. Busca otra dirección.");
        setOutOfCoverage(true);
        setHasSearched(true);
        return false;
      }
      setPosition([lat, lng]);
      // La zona pedida para el punto anterior ya no vale. Teclear en el
      // buscador NO la cancela (cancelPending no la toca): solo moverse.
      zonaAbortRef.current?.abort();

      setShowMap(true);
      setLocationError(null);
      // La etiqueta se publica; las coordenadas siguen su campo privado.
      // Permitir guardar el punto aunque la dirección tarde o no esté disponible.
      const fallback = publicLocationLabel();
      etiquetasRef.current = { detallada: fallback, zona: null };
      setSearchQuery(fallback);
      onChange({ lat, lng, address: fallback });

      if (inversaRef.current) clearTimeout(inversaRef.current);
      inversaAbortRef.current?.abort();

      inversaRef.current = setTimeout(() => {
        const control = new AbortController();
        inversaAbortRef.current = control;
        reverseGeocodeWithApple(lat, lng, control.signal)
          .then((data) => {
            if (control.signal.aborted) return;
            if (data?.fullName) {
              const detallada = publicLocationLabel(data.fullName);
              etiquetasRef.current = { detallada, zona: data.zona ? publicLocationLabel(data.zona) : null };
              setSearchQuery(detallada);
              onChange({ lat, lng, address: etiquetaPara(etiquetasRef.current, precisionRef.current) });
            }
          })
          .catch(() => {});
      }, 800);
      return true;
    },
    [onChange, cancelPending, cobertura]
  );

  useEffect(() => {
    return () => {
      searchSeqRef.current++;
      if (inversaRef.current) clearTimeout(inversaRef.current);
      if (debounceRef.current) clearTimeout(debounceRef.current);
      inversaAbortRef.current?.abort();
      searchAbortRef.current?.abort();
      zonaAbortRef.current?.abort();
    };
  }, []);

  /** Colonia y ciudad del punto, para la etiqueta aproximada. */
  function pedirZona(lat: number, lng: number) {
    zonaAbortRef.current?.abort();
    const control = new AbortController();
    zonaAbortRef.current = control;
    reverseGeocodeWithApple(lat, lng, control.signal)
      .then((data) => {
        if (control.signal.aborted || !etiquetasRef.current) return;
        etiquetasRef.current = { ...etiquetasRef.current, zona: data?.zona ? publicLocationLabel(data.zona) : null };
        if (precisionRef.current === "aproximada") onChange({ lat, lng, address: etiquetaPara(etiquetasRef.current, "aproximada") });
      })
      .catch(() => {});
  }

  // Cambiar de modo NO mueve ni quita la seleccion: solo cambia la etiqueta
  // que se publica (y la vista previa). Al pasar a aproximada sin zona aun,
  // se pide a la inversa; mientras llega, la etiqueta generica.
  useEffect(() => {
    if (precisionRef.current === precision) return;
    precisionRef.current = precision;
    if (!position || !precision) return;
    const [lat, lng] = position;
    onChange({ lat, lng, address: etiquetaPara(etiquetasRef.current, precision) });
    if (precision === "aproximada" && !etiquetasRef.current?.zona) pedirZona(lat, lng);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo cuando cambia el modo
  }, [precision]);

  function handleSearch(q: string) {
    cancelPending();
    setSearchQuery(q);

    if (q.trim().length < 3) {
      setSuggestions([]);
      setSearching(false);
      setHasSearched(false);
      return;
    }

    setSearching(true);
    const currentSeq = ++searchSeqRef.current;

    debounceRef.current = setTimeout(async () => {
      const controller = new AbortController();
      searchAbortRef.current = controller;

      try {
        const results = await searchLocations(q, {
          center: { lat: (position ?? view)[0], lng: (position ?? view)[1] },
          limit: 5,
          signal: controller.signal,
          cobertura,
        });

        if (searchSeqRef.current === currentSeq && !controller.signal.aborted) {
          setSuggestions(results.results);
          setOutOfCoverage(results.outOfCoverage);
          setOutsideMexico(results.reason === "fuera-de-mexico");
          setSearchFailed(Boolean(results.error));
          setHasSearched(true);
        }
      } catch {
        if (searchSeqRef.current === currentSeq) {
          setSuggestions([]);
          setOutOfCoverage(false);
          setOutsideMexico(false);
          setSearchFailed(true);
          setHasSearched(true);
        }
      } finally {
        if (searchSeqRef.current === currentSeq) {
          setSearching(false);
        }
      }
    }, 350);
  }

  async function selectSuggestion(s: LocationSearchResult) {
    cancelPending();
    const sequence = searchSeqRef.current;
    setSearchQuery(s.name);
    setSuggestions([]);
    setSearching(true);

    try {
    const resolved = await resolveLocationCoordinates(s, {
      lat: (position ?? view)[0],
      lng: (position ?? view)[1],
    }, undefined, cobertura);
    if (sequence !== searchSeqRef.current) return;
    setSearching(false);

    // Esta es la zona de entrega de un vendedor: plantarla en el centro del mapa
    // porque la resolucion fallo es peor que no hacer nada.
    if (resolved.needsResolution || !Number.isFinite(resolved.lat) || !Number.isFinite(resolved.lng)) {
      setOutOfCoverage(!!resolved.outOfCoverage);
      setOutsideMexico(resolved.rejectionReason === "fuera-de-mexico");
      setSearchFailed(!resolved.rejectionReason);
      setHasSearched(true);
      return;
    }

    setHasSearched(false);
    setOutOfCoverage(false);
    setOutsideMexico(false);
    setPosition([resolved.lat, resolved.lng]);
    setView([resolved.lat, resolved.lng]);
    setViewZoom(14);
    setShowMap(true);
    setLocationError(null);
    const address = publicLocationLabel(resolved.fullName);
    etiquetasRef.current = { detallada: address, zona: null };
    zonaAbortRef.current?.abort();
    setSearchQuery(address);
    onChange({ lat: resolved.lat, lng: resolved.lng, address: etiquetaPara(etiquetasRef.current, precisionRef.current) });
    // La busqueda trae la direccion completa; la zona sale de la inversa.
    if (precision) pedirZona(resolved.lat, resolved.lng);
    } catch {
      if (sequence === searchSeqRef.current) setLocationError("No se pudo elegir esa ubicación. Intenta de nuevo.");
    } finally {
      if (sequence === searchSeqRef.current) setSearching(false);
    }
  }

  /**
   * La X del buscador solo limpia el TEXTO. Antes llamaba a clearLocation y
   * emitia onChange(null): al editar una publicacion, borrar lo escrito para
   * probar otra direccion ya contaba como "quitar ubicacion", y si el vendedor
   * guardaba sin elegir una sugerencia, la publicacion perdia ubicacion_geo,
   * ubicacion y delivery_radius_km sin ninguna confirmacion, y desaparecia de
   * "Cerca de ti". Quitar la ubicacion es el boton explicito de abajo.
   */
  function clearSearch() {
    cancelPending();
    setLocationError(null);
    setSearchQuery("");
    setSuggestions([]);
    setHasSearched(false);
  }

  function clearLocation() {
    clearSearch();
    zonaAbortRef.current?.abort();
    etiquetasRef.current = null;
    setShowMap(false);
    setPosition(null);
    setView(PUEBLA_OVERVIEW);
    setViewZoom(showMapInitially ? 11 : 14);
    onChange(null);
  }

  function useMyLocation() {
    cancelPending();
    const sequence = searchSeqRef.current;
    setLocationError(null);
    if (!navigator.geolocation) { setLocationError("Geolocalización no disponible. Busca una dirección."); return; }
    setGpsPending(true);
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (sequence !== searchSeqRef.current) return;
      if (handleDrag(coords.latitude, coords.longitude)) {
        setView([coords.latitude, coords.longitude]);
        setViewZoom(14);
      }
    }, () => {
      if (sequence !== searchSeqRef.current) return;
      setGpsPending(false);
      setLocationError("No pudimos obtener tu ubicación. Puedes buscar y elegir una dirección.");
    }, { timeout: 8000, maximumAge: 0 });
  }

  return (
    <div className="space-y-3" data-no-page-swipe="true" data-no-pull-to-refresh="true">
      {allowGeolocation && <button type="button" onClick={useMyLocation} disabled={gpsPending}
        className="min-h-11 rounded-full border border-border px-4 text-sm font-medium text-foreground disabled:opacity-60">
        {gpsPending ? "Obteniendo ubicación…" : "Usar mi ubicación"}
      </button>}
      {locationError && <p role="status" className="text-sm text-fg-muted">{locationError}</p>}
      {!mapkit.isReady && <p role="status" className="text-xs text-fg-muted">Preparando búsqueda de ubicaciones…</p>}
      {mapkit.isReady && !mapkit.isAvailable && <p role="status" className="text-sm text-fg-muted">
        No se pudo cargar el buscador. <button type="button" disabled={mapkit.retryWaitSeconds > 0} onClick={mapkit.retry} className="underline">Reintentar</button>
      </p>}
      {/* Search — always visible */}
      <div className="relative">
        <div className="flex items-center gap-2 rounded-xl product-card-btn px-3 py-2.5">
          <Search className="w-4 h-4 text-muted-foreground shrink-0" />
          <input
            type="text"
            disabled={!mapkit.isAvailable}
            value={searchQuery}
            onChange={(e) => handleSearch(e.target.value)}
            placeholder={placeholder}
            aria-label={placeholder}
            className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground/50"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={clearSearch}
              aria-label="Borrar búsqueda"
              className="text-muted-foreground hover:text-foreground"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Searching indicator */}
        {searching && suggestions.length === 0 && (
          <div className="absolute z-[9999] top-full left-0 right-0 mt-1 rounded-xl border bg-card shadow-2xl p-4 text-center text-sm text-muted-foreground flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            Buscando ubicaciones...
          </div>
        )}

        {/* Empty results indicator */}
        {!searching && hasSearched && suggestions.length === 0 && searchQuery.trim().length >= 3 && (
          <div className="absolute z-[9999] top-full left-0 right-0 mt-1 rounded-xl border bg-card shadow-2xl p-4 text-center text-sm text-muted-foreground">
            {outsideMexico
              ? "Ese lugar está fuera de México."
              : outOfCoverage
              ? "Encontramos ese lugar, pero está fuera de la zona donde VICINO opera por ahora."
              : searchFailed
              ? "No pudimos buscar. Intenta de nuevo."
              : "No se encontraron ubicaciones para esa búsqueda."}
            {searchFailed && !outsideMexico && !outOfCoverage && (
              <button
                type="button"
                aria-label="Reintentar búsqueda"
                onClick={() => handleSearch(searchQuery)}
                className="mx-auto mt-1 block min-h-11 px-3 font-semibold text-brand-texto underline underline-offset-4"
              >
                Reintentar
              </button>
            )}
          </div>
        )}

        {/* Results dropdown */}
        {suggestions.length > 0 && (
          <div className="absolute z-[9999] top-full left-0 right-0 mt-1 rounded-xl product-card-custom shadow-2xl max-h-60 overflow-y-auto">
            {suggestions.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => selectSuggestion(s)}
                className="w-full text-left px-4 py-3 text-sm hover:bg-primary/10 transition-colors border-b border-border/20 last:border-0 flex items-start gap-2.5"
              >
                <MapPin className="w-3.5 h-3.5 text-brand-texto mt-0.5 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium truncate">{s.name}</span>
                    {s.distanceKm !== undefined && (
                      <span className="shrink-0 text-[10px] text-muted-foreground">
                        {s.distanceKm < 1 ? "< 1 km" : `${s.distanceKm.toFixed(1)} km`}
                      </span>
                    )}
                  </div>
                  {s.subtitle && (
                    <p className="line-clamp-1 text-xs text-muted-foreground mt-0.5">
                      {s.subtitle}
                    </p>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {controlEntreBuscadorYMapa}

      {/* La vista inicial no selecciona ni emite coordenadas al formulario. */}
      {(showMapInitially || showMap) && (
        <>
          <div
            className="rounded-xl overflow-hidden product-card-custom"
            style={{ height: 250 }}
          >
            <AppleMapContainer
              center={view}
              markerPosition={position}
              zoom={viewZoom}
              draggableMarker
              onMarkerDragEnd={handleDrag}
              onMapClick={handleDrag}
              radiusKm={position && onRadiusChange && showRadiusPreview ? radius : position && precision === "aproximada" ? radioVistaPreviaKm(decimalesAproximada) : undefined}
              circleCenter={position && precision === "aproximada" && !(onRadiusChange && showRadiusPreview) ? centroAproximado(position[0], position[1], decimalesAproximada) : undefined}
              height={250}
            />
          </div>
          {position && precision && <p className="text-xs text-muted-foreground" aria-live="polite">
            {precision === "exacta"
              ? "Vista previa: así verán los compradores tu punto en la ficha y en el mapa."
              : `Vista previa: los compradores verán el círculo, un área de ${textoTamanoAproximado(decimalesAproximada)}. Tu punto no se publica.`}
          </p>}

          {position && onRadiusChange && showRadiusControl && <div className="flex items-center gap-3">
            <label className="text-xs text-muted-foreground shrink-0">Radio:</label>
            <input
              type="range"
              min={1}
              max={50}
              value={radius}
              onChange={(e) => {
                const r = Number(e.target.value);
                setRadius(r);
                onRadiusChange?.(r);
              }}
              aria-label="Radio de entrega"
              className="flex-1 accent-[var(--brand)]"
            />
            <span className="text-sm font-medium w-12 text-right">{radius} km</span>
          </div>}

          {position && <button
            type="button"
            onClick={clearLocation}
            className="text-xs text-muted-foreground hover:text-red-400 transition-colors"
          >
            ✕ Quitar ubicación
          </button>}
        </>
      )}
    </div>
  );
}
