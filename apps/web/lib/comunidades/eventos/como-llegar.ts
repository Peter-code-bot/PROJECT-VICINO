const BASE = "https://www.google.com/maps/dir/?api=1&destination=";

export function enlaceComoLlegar(l: {
  lat: number | null;
  lng: number | null;
  nombre: string;
  direccion: string | null;
}): string {
  if (l.lat !== null && l.lng !== null) return `${BASE}${l.lat},${l.lng}`;
  const destino = l.direccion ? `${l.nombre}, ${l.direccion}` : l.nombre;
  return `${BASE}${encodeURIComponent(destino)}`;
}
