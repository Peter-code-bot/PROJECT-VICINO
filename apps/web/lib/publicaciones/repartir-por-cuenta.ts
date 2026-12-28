/** Cómo terminó una lista: de qué cuenta es la última y cuántas suyas van seguidas. */
export interface Racha {
  cuenta: string;
  seguidas: number;
}

interface Opciones {
  /** Cuántas se van a enseñar. El reparto solo mira hasta ahí; si no se dice, son todas. */
  visibles?: number;
  /** Cómo terminó la página anterior, si esta la continúa. */
  racha?: Racha;
}

/** Las que enseña «Recientes» en Inicio. */
export const RECIENTES_A_LA_VISTA = 20;

/** Las que pueden ir seguidas de una misma cuenta. */
const SEGUIDAS = 2;

/**
 * La cuenta que hay que ir soltando ya: tiene tantas pendientes que, si se le adelanta otra, las
 * demás no alcanzan para separarla antes del último hueco.
 */
function cuentaQueApremia(pendientes: readonly { cuenta: string | null }[], huecos: number): string | null {
  const cuantas = new Map<string, number>();
  for (const { cuenta } of pendientes) if (cuenta !== null) cuantas.set(cuenta, (cuantas.get(cuenta) ?? 0) + 1);
  for (const [cuenta, suyas] of cuantas) {
    const deOtras = pendientes.length - suyas;
    if (Math.min(suyas, huecos - deOtras) > SEGUIDAS * deOtras) return cuenta;
  }
  return null;
}

/**
 * Las mismas publicaciones sin más de dos seguidas de la misma cuenta, mientras haya otra con
 * quién alternarla. No quita ninguna: la primera sigue siendo la primera, las de cada cuenta
 * conservan su orden, y solo se adelanta lo necesario. A la que no se le conoce cuenta no se le
 * aplica límite.
 */
export function repartirPorCuenta<T>(
  publicaciones: readonly T[],
  cuentaDe: (publicacion: T) => string | null | undefined,
  { visibles = publicaciones.length, racha: anterior }: Opciones = {},
): { publicaciones: T[]; racha: Racha | undefined } {
  let pendientes = publicaciones.map((publicacion) => ({ publicacion, cuenta: cuentaDe(publicacion) ?? null }));
  let racha = anterior;
  const salen: T[] = [];

  while (pendientes.length > 0) {
    const masNueva = pendientes[0]!;
    const agotada = racha && racha.seguidas >= SEGUIDAS ? racha.cuenta : null;
    const apremia = cuentaQueApremia(pendientes, visibles - salen.length);
    const puede = ({ cuenta }: typeof masNueva) =>
      apremia !== null && apremia !== agotada ? cuenta === apremia : cuenta === null || cuenta !== agotada;
    // Sin página anterior, la primera es siempre la más nueva.
    const esLaPrimera = salen.length === 0 && !anterior;
    const sigue = esLaPrimera ? masNueva : pendientes.find(puede) ?? masNueva;

    const { cuenta } = sigue;
    racha = cuenta === null ? undefined : { cuenta, seguidas: cuenta === racha?.cuenta ? Math.min(racha.seguidas + 1, SEGUIDAS) : 1 };
    salen.push(sigue.publicacion);
    pendientes = pendientes.filter((otra) => otra !== sigue);
  }

  return { publicaciones: salen, racha };
}
