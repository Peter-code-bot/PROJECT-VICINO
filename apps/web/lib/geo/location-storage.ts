/**
 * Módulo centralizado de persistencia de ubicación geográfica (P1-6).
 * La cookie `vicino_location` es la FUENTE DE VERDAD (leída por el servidor para el feed).
 * `localStorage` actúa como ESPEJO enriquecido en cliente (nombres, precisión, etc.).
 *
 * Nada de lo que se guarda lleva el punto exacto: tres decimales, unos 110 m, en la cookie,
 * en el espejo y en los lugares recientes.
 */

export interface GeoPosition {
  lat: number;
  lng: number;
  accuracy?: number;
  radius?: number;
  name?: string;
  fullName?: string;
}

export const STORAGE_KEY = "vicino_last_location";
export const RECENT_LOCATIONS_KEY = "vicino_recent_locations";
export const COOKIE_LOCATION = "vicino_location";
export const COOKIE_RADIUS = "vicino_radius";

/** Accesible al servidor; un año, o cero para borrarla. En https solo viaja por https. */
function ponerCookie(clave: string, valor: string | number, maxAge = 31536000): void {
  const segura = typeof location !== "undefined" && location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${clave}=${valor}; path=/; max-age=${maxAge}; SameSite=Lax${segura}`;
}

/** Lo guardado: el punto redondeado y la marca de la elección que lo escribió. */
type Espejo = GeoPosition & { marca?: string };

/**
 * Dos lugares vecinos quedan iguales al redondear. El punto exacto de la última elección se queda
 * en la memoria de esta página, y la marca dice si lo guardado sigue siendo de esa elección.
 */
let ultimaEleccion: { lat: number; lng: number; marca: string } | null = null;

export function isValidRadius(radius: number): boolean {
  return Number.isFinite(radius) && radius >= 500 && radius <= 50000;
}

function cookieValue(key: string): string | null {
  const entry = document.cookie.split(/;\s*/).find((c) => c.startsWith(`${key}=`));
  return entry ? entry.slice(key.length + 1) : null;
}

export function parseCoordinates(val: string): { lat: number; lng: number } | null {
  const parts = val.split(",").map((p) => p.trim() ? Number(p.trim()) : NaN);
  if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && Math.abs(parts[0]!) <= 90 && Math.abs(parts[1]!) <= 180) {
    return { lat: parts[0]!, lng: parts[1]! };
  }
  return null;
}

/** Un punto sin dirección se llama por sus números: con los mismos decimales que se guardan. */
export function nombreDePunto(lat: number, lng: number): string {
  return `Punto del mapa (${lat.toFixed(3)}, ${lng.toFixed(3)})`;
}

const nombreRedondeado = (nombre: unknown): unknown =>
  typeof nombre === "string" ? nombre.replace(/-?\d+\.\d{4,}/g, (numero) => Number(numero).toFixed(3)) : nombre;

/** Lo que se guarda de un punto: sin la precisión del GPS, que solo sirve para el punto exacto. */
export function redondearPunto<T extends { lat: number; lng: number; accuracy?: unknown; name?: unknown; fullName?: unknown }>(punto: T): T {
  return {
    ...punto,
    accuracy: undefined,
    lat: Number(punto.lat.toFixed(3)),
    lng: Number(punto.lng.toFixed(3)),
    name: nombreRedondeado(punto.name),
    fullName: nombreRedondeado(punto.fullName),
  };
}

function sinPuntoExacto(guardado: unknown): unknown {
  const punto = guardado as { lat?: unknown; lng?: unknown } | null;
  return typeof punto?.lat === "number" && typeof punto.lng === "number"
    ? redondearPunto(guardado as { lat: number; lng: number })
    : guardado;
}

/** Lo guardado hasta diciembre de 2026 llevaba el punto exacto: se redondea al leerlo, con su nombre. */
function redondearLoGuardado(): void {
  for (const llave of [STORAGE_KEY, RECENT_LOCATIONS_KEY]) {
    try {
      const antes = localStorage.getItem(llave);
      if (!antes) continue;
      const guardado: unknown = JSON.parse(antes);
      const despues = JSON.stringify(Array.isArray(guardado) ? guardado.map(sinPuntoExacto) : sinPuntoExacto(guardado));
      if (despues !== antes) localStorage.setItem(llave, despues);
    } catch { /* Ilegible o sin permiso: lo descarta quien lo lee. */ }
  }
}

/**
 * Lee la ubicación actual.
 * Prioridad: Cookie `vicino_location` (servidor/fuente de verdad), enriquecida con `localStorage` (espejo).
 */
export function readLocation(): GeoPosition | null {
  if (typeof document === "undefined") return null;

  redondearLoGuardado();
  try {
    const cookies = document.cookie ? document.cookie.split(/;\s*/) : [];
    const locationCookie = cookies.find((c) => c.startsWith(`${COOKIE_LOCATION}=`));
    const radiusCookie = cookies.find((c) => c.startsWith(`${COOKIE_RADIUS}=`));

    const rawLocValue = locationCookie ? locationCookie.split("=")[1] : null;
    const cookieCoords = rawLocValue ? parseCoordinates(decodeURIComponent(rawLocValue)) : null;

    let mirror: GeoPosition | null = null;
    try {
      const rawMirror = localStorage.getItem(STORAGE_KEY);
      if (rawMirror) {
        const candidate = JSON.parse(rawMirror) as GeoPosition;
        if (candidate && Number.isFinite(candidate.lat) && Number.isFinite(candidate.lng) && Math.abs(candidate.lat) <= 90 && Math.abs(candidate.lng) <= 180) {
          mirror = { lat: candidate.lat, lng: candidate.lng, name: typeof candidate.name === "string" ? candidate.name : undefined, fullName: typeof candidate.fullName === "string" ? candidate.fullName : undefined };
        }
      }
    } catch {
      mirror = null;
    }

    if (cookieCoords) {
      const candidateRadius = radiusCookie ? Number(radiusCookie.split("=")[1]) : 10000;
      const radiusVal = isValidRadius(candidateRadius) ? candidateRadius : 10000;

      // Cookie and mirror must identify the same stored point (cookie precision: 3 decimals).
      if (
        mirror &&
        mirror.lat.toFixed(3) === cookieCoords.lat.toFixed(3) &&
        mirror.lng.toFixed(3) === cookieCoords.lng.toFixed(3)
      ) {
        return {
          ...mirror,
          lat: cookieCoords.lat,
          lng: cookieCoords.lng,
          radius: radiusVal,
        };
      }

      // Si no coincide el espejo, la cookie manda
      const pos: GeoPosition = {
        lat: cookieCoords.lat,
        lng: cookieCoords.lng,
        radius: radiusVal,
      };

      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(pos));
      } catch {
        // storage quota
      }
      return pos;
    }

    // A mirror alone never establishes an applied server location.
    return null;
  } catch {
    return null;
  }
}

/**
 * Escribe la ubicación geográfica sincronizando primero la cookie (fuente de verdad)
 * y luego el espejo en localStorage.
 */
export function writeLocation(pos: GeoPosition): boolean {
  if (typeof document === "undefined") return false;

  if (
    !Number.isFinite(pos.lat) ||
    !Number.isFinite(pos.lng) ||
    Math.abs(pos.lat) > 90 ||
    Math.abs(pos.lng) > 180
  ) {
    return false;
  }

  const lat3 = pos.lat.toFixed(3);
  const lng3 = pos.lng.toFixed(3);
  const radius = pos.radius ?? 10000;
  if (!isValidRadius(radius)) return false;
  const punto = `${lat3},${lng3}`;
  let previousLocation: string | null, previousRadius: string | null;
  try {
    previousLocation = cookieValue(COOKIE_LOCATION);
    previousRadius = cookieValue(COOKIE_RADIUS);
  } catch { return false; }
  const changed = previousLocation !== punto || previousRadius !== String(radius);

  const restore = () => {
    for (const [key, value] of [[COOKIE_LOCATION, previousLocation], [COOKIE_RADIUS, previousRadius]] as const) {
      if (value === null) ponerCookie(key, "", 0);
      else ponerCookie(key, value);
    }
  };

  try {
    // 1. Fuente de verdad: Cookie accesible al servidor (SameSite=Lax, 1 año)
    if (changed) {
      ponerCookie(COOKIE_LOCATION, punto);
      ponerCookie(COOKIE_RADIUS, radius);
    }
    if (cookieValue(COOKIE_LOCATION) !== punto || cookieValue(COOKIE_RADIUS) !== String(radius)) {
      restore();
      return false;
    }
  } catch {
    try { restore(); } catch { /* Cookie access may be blocked entirely. */ }
    return false;
  }

  // Mirror failure must not suppress a confirmed canonical update.
  const mirror: GeoPosition = redondearPunto({
    lat: pos.lat,
    lng: pos.lng,
    radius,
    name: pos.name,
    fullName: pos.fullName,
  });
  ultimaEleccion = null;
  try {
    const marca = Math.random().toString(36).slice(2);
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...mirror, marca } satisfies Espejo));
    ultimaEleccion = { lat: pos.lat, lng: pos.lng, marca };
  } catch { /* quota or private mode */ }

  // Listo can repeat the confirmed apply without refreshing the feed twice.
  if (changed) {
    window.dispatchEvent(
      new CustomEvent("vicino_location_updated", { detail: mirror })
    );
  }
  return true;
}

/** Enrich only the point already applied; labels never invalidate nearby feeds. */
export function updateLocationLabel(
  expected: { lat: number; lng: number },
  label: { name: string; fullName: string },
): boolean {
  const current = readLocation();
  if (!current || !Number.isFinite(expected.lat) || !Number.isFinite(expected.lng)
    || current.lat.toFixed(3) !== expected.lat.toFixed(3)
    || current.lng.toFixed(3) !== expected.lng.toFixed(3)) return false;
  // A newer selection in the same cookie grid must also keep its own name.
  if (ultimaEleccion?.lat !== expected.lat || ultimaEleccion.lng !== expected.lng) return false;
  const { marca } = ultimaEleccion;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    // Otra pestaña pudo elegir un vecino después.
    if ((raw ? JSON.parse(raw) as Espejo : null)?.marca !== marca) return false;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...current, ...label, marca } satisfies Espejo));
  } catch { return false; }
  window.dispatchEvent(new CustomEvent("vicino_location_label_updated", { detail: { ...current, ...label } }));
  return true;
}

/**
 * Limpia la ubicación de cookies y almacenamiento local. Dice si de verdad se quitó.
 */
export function clearLocation(): boolean {
  if (typeof document === "undefined") return false;
  try {
    ponerCookie(COOKIE_LOCATION, "", 0);
    ponerCookie(COOKIE_RADIUS, "", 0);
    if (cookieValue(COOKIE_LOCATION) !== null || cookieValue(COOKIE_RADIUS) !== null) return false;
  } catch {
    return false;
  }
  ultimaEleccion = null;
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* mirror only */ }
  window.dispatchEvent(new CustomEvent("vicino_location_updated", { detail: null }));
  return true;
}
