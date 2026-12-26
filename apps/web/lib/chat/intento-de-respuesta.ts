import { operacionCerrada, type ChatOperation, type OperationAction } from "./operations";

/** En qué quedó lo último que se tocó en una venta. */
export type Intento =
  /** El servidor dijo que no, y `texto` dice por qué. Se quita al terminar la venta, salvo que lo explique. */
  | { paso: "negado"; texto: string; explicaElCierre?: boolean }
  /** Se cortó a medio camino: pudo guardarse o no. `comprobado`: una lectura de después ya dijo que no. */
  | { paso: "sin_respuesta"; accion: OperationAction; comprobado?: boolean }
  /** Quedó guardada, y falta volver a leer la venta. */
  | { paso: "guardado" };
export type Intentos = Record<string, Intento | undefined>;

/** Es buena noticia: la tarjeta no la pinta como error. */
export const RESPUESTA_GUARDADA = "Tu respuesta quedó guardada. Falta que la venta se actualice en esta pantalla.";

const seSigueOfreciendo = (op: ChatOperation, accion: OperationAction) =>
  ({ accept: op.canRespond, confirm: op.canConfirm, reject: op.canReject })[accion];

/**
 * Lo que queda de cada intento después de leer las ventas. La lectura tiene que haber empezado después del intento: si
 * lo que se pidió se sigue ofreciendo, no aparece guardado; si ya no, no hay nada que repetir ni que explicar.
 */
export function trasLeer(intentos: Intentos, buscar: (clave: string) => ChatOperation | undefined): Intentos {
  return Object.fromEntries(Object.entries(intentos).flatMap(([clave, intento]): Array<[string, Intento]> => {
    if (!intento || intento.paso === "guardado") return [];
    if (intento.paso === "negado") return [[clave, intento]];
    const op = buscar(clave);
    return op && seSigueOfreciendo(op, intento.accion) ? [[clave, { ...intento, comprobado: true }]] : [];
  }));
}

/** Lo que dice la tarjeta de ese intento. `alDia`: el estado de la venta está comprobado y sus botones se pueden tocar. */
export function avisoDelIntento(intento: Intento | undefined, op: ChatOperation, alDia: boolean): string | undefined {
  switch (intento?.paso) {
    case "negado":
      return intento.explicaElCierre || !operacionCerrada(op.status) ? intento.texto : undefined;
    case "guardado":
      return RESPUESTA_GUARDADA;
    case "sin_respuesta":
      if (!intento.comprobado) return "No sabemos si tu respuesta llegó. Seguimos revisando.";
      return alDia
        ? "Tu respuesta no aparece guardada. Puedes repetirla: no se duplica."
        : "Tu respuesta no aparece guardada. Podrás repetirla cuando vuelva la señal.";
    default:
      return undefined;
  }
}
