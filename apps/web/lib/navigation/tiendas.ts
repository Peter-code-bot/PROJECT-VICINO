/** Las dos fichas donde se baja la app, abiertas al público. */
export interface Tienda {
  /** Lo que dice el enlace. */
  texto: string;
  href: string;
}

const APP_STORE: Tienda = { texto: "Bajar en la App Store", href: "https://apps.apple.com/mx/app/vicino/id6779282941" };
const GOOGLE_PLAY: Tienda = { texto: "Bajar en Google Play", href: "https://play.google.com/store/apps/details?id=com.vicino.mx" };

// Fijas: useSyncExternalStore compara por referencia.
const SOLO_APP_STORE: readonly Tienda[] = [APP_STORE];
const SOLO_GOOGLE_PLAY: readonly Tienda[] = [GOOGLE_PLAY];
export const LAS_DOS_TIENDAS: readonly Tienda[] = [APP_STORE, GOOGLE_PLAY];

/** La tienda de ese teléfono; en una computadora, las dos. Un iPad se presenta como Mac: también ve las dos. */
export function tiendasPara(userAgent: string): readonly Tienda[] {
  if (/iPhone|iPod/.test(userAgent)) return SOLO_APP_STORE;
  if (/Android/.test(userAgent)) return SOLO_GOOGLE_PLAY;
  return LAS_DOS_TIENDAS;
}
