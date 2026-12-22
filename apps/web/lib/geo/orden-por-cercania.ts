/**
 * Pone primero lo más cercano, sin quitar ni agregar publicaciones.
 *
 * `cercanas` llega de la base ya ordenada por distancia. Lo que no está en ella
 * (la base da 300 como mucho) va al final en el orden que traía, y con la lista
 * vacía no cambia nada.
 */
export function ordenarPorCercania<T extends { id: string }>(publicaciones: readonly T[], cercanas: readonly { id: string }[]): T[] {
  const lugares = new Map(cercanas.map(({ id }, lugar) => [id, lugar]));
  const lugarDe = ({ id }: T) => lugares.get(id) ?? cercanas.length;
  return [...publicaciones].sort((a, b) => lugarDe(a) - lugarDe(b));
}

const ORDENES = new Set(["nearest", "newest", "price_asc", "price_desc", "most_sold"]);

/**
 * El orden con el que sale el buscador. Quien no ha elegido uno, o trae en el enlace
 * uno que no existe, ve primero lo más cercano; sin ubicación, lo más nuevo, aunque
 * el enlace diga `sort=nearest`.
 */
export function ordenDeBusqueda(sort: string | undefined, hayUbicacion: boolean): string {
  if (!sort || !ORDENES.has(sort) || (sort === "nearest" && !hayUbicacion)) return hayUbicacion ? "nearest" : "newest";
  return sort;
}
