/**
 * Lo que una tarjeta ya enseñaba cuando se tocó para abrir su ficha. Vive en la
 * memoria de la página: solo se escribe desde el toque, nunca en el servidor, y
 * dura lo que dura esa visita. Si durara más, quien volviera a la publicación por
 * otro lado vería un instante el precio o la foto de antes.
 */
export interface TarjetaTocada {
  /** La dirección de la ficha a la que lleva. */
  ruta: string;
  titulo: string;
  precio: number | string | null;
  modoPrecio: string | null;
  unidadPrecio?: string | null;
  /** La foto o el video tal como está guardado. */
  imagen: string | null;
  /** La versión de esa foto que el teléfono ya bajó; null si aún no bajaba. */
  fotoVista: string | null;
}

let ultima: TarjetaTocada | null = null;

export function recordarTarjetaTocada(tarjeta: TarjetaTocada): void {
  ultima = tarjeta;
}

/** Olvida la tarjeta en cualquier pantalla que no sea la ficha que abrió. */
export function olvidarTarjetaFueraDe(ruta: string | null): void {
  if (ultima?.ruta !== ruta) ultima = null;
}

/** La tarjeta tocada, solo si lleva a esta dirección. */
export function tarjetaTocada(ruta: string): TarjetaTocada | null {
  return ultima?.ruta === ruta ? ultima : null;
}

/** La versión de esta foto que ya se vio en la tarjeta tocada. */
export function fotoYaVista(imagen: string): string | null {
  return ultima?.imagen === imagen ? ultima.fotoVista : null;
}
