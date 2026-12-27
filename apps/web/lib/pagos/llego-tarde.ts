import type { EstadoOrden } from "./tipos";

/**
 * Las dos partes actuan a la vez: la base atiende a la primera y a la otra la rechaza. En cuanto se vuelve a leer la
 * orden se va el boton de quien llego tarde, y con el su error, sin tiempo de leerlo. Esto lo dice la tarjeta en su
 * lugar, y solo mientras sea cierto.
 */

/** Lo que intento quien llego tarde. */
export type Intento = "cancelar" | "cobrar" | "reclamar";

/** Lo que hizo antes la otra parte. */
type QuePaso = "cobro" | "revision" | "cancelado";

export interface LlegoTarde {
  intento: Intento | "cancelar_fallo";
  /** Como estaba el pago al tocar el boton. Mientras se siga leyendo igual, no se sabe que paso. */
  desde: EstadoOrden;
  quePaso: QuePaso | null;
}

const QUE_PASO: Readonly<Partial<Record<EstadoOrden, QuePaso>>> = {
  captura_pendiente: "cobro",
  captura_fallida: "cobro",
  cobrada: "cobro",
  en_disputa: "revision",
  cancelada: "cancelado",
};

/** Sin texto: termino como queria, lo dice el estado, o (un reclamo mientras se cobra) lo dice su formulario. */
const AVISOS: Readonly<Record<LlegoTarde["intento"], Readonly<Partial<Record<QuePaso, string>>>>> = {
  cancelar: {
    cobro: "No se canceló: el cobro ya había empezado.",
    revision: "No se canceló: el pago está en revisión.",
  },
  // Fallo por otra cosa o nadie contesto: no se sabe si el cobro empezo antes o despues de intentarlo.
  cancelar_fallo: {
    cobro: "El pago no se canceló.",
    revision: "No se canceló: el pago está en revisión.",
  },
  cobrar: {
    cancelado: "El pago se canceló: ya no se puede cobrar. No entregues el producto.",
    revision: "El pago está en revisión: por ahora no se puede cobrar. No entregues hasta ver Cobrado.",
  },
  reclamar: {
    cancelado: "Tu reclamo no se envió: el pago se canceló.",
    revision: "Tu reclamo no se envió: el pago está en revisión.",
  },
};

/** Los hints con los que la base dice que el pago ya no estaba como se veia. */
const YA_CAMBIO: ReadonlySet<string> = new Set(["estado_no_permite", "orden_no_autorizada"]);

/**
 * Lo que se recuerda de un rechazo: que el pago ya habia cambiado. De cobrar y de reclamar, nada mas: cualquier otro
 * error lo dice su boton, y si nadie contesto pudieron hacerse. De cancelar, todos: de `cancelada` no se sale, asi que
 * leer otra cosa es que no se cancelo.
 */
export function llegoTarde(intento: Intento, desde: EstadoOrden, rechazo: string): LlegoTarde | null {
  if (YA_CAMBIO.has(rechazo)) return { intento, desde, quePaso: null };
  return intento === "cancelar" ? { intento: "cancelar_fallo", desde, quePaso: null } : null;
}

/** La primera lectura distinta dice que paso antes. Si despues vuelve a cambiar, eso ya no es de este intento: se olvida. */
export function trasLeer(tarde: LlegoTarde, estado: EstadoOrden): LlegoTarde | null {
  const ahora = QUE_PASO[estado] ?? null;
  if (tarde.quePaso !== null) return ahora === tarde.quePaso ? tarde : null;
  return ahora === null || estado === tarde.desde ? tarde : { ...tarde, quePaso: ahora };
}

export function avisoDeTarde({ intento, quePaso }: LlegoTarde): string | null {
  return quePaso === null ? null : AVISOS[intento][quePaso] ?? null;
}
