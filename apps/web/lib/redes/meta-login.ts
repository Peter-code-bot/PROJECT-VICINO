import "server-only";

/**
 * La ventana de Meta donde se da el permiso, y el canje de lo que devuelve. Las
 * rutas del viaje solo conocen estas dos funciones.
 *
 * Todavía no hay con qué hablarle a Meta: no hay ventana que abrir, y una vuelta
 * termina en «Meta no contestó».
 */
import type { RedConectable } from "./estados-de-conexion";
import type { MotivoDelViaje } from "./finales-del-viaje";

/** Un intento cuya vuelta la base ya dio por buena. */
export interface IntentoDeVuelta {
  intento: string;
  tienda: string;
  red: RedConectable;
}

/**
 * `por_confirmar`: la llave ya quedó cifrada en la base y falta que la tienda
 * confirme. Solo si dio todos los permisos que se le pidieron: si falta uno, es
 * `falta_permiso`. `cuentas` son los nombres de las que compartió; vacío el que Meta
 * no haya dado.
 */
export type CanjeEnMeta = { comprobante: string; cuentas: string[] } | { motivo: MotivoDelViaje };

/** A dónde va «Continuar con Meta». Meta devuelve `estado` en `state`. Null: no hay ventana que abrir. */
export function direccionEnMeta(red: RedConectable, estado: string): string | null {
  void red;
  void estado;
  return null;
}

/**
 * Cambia el código de la vuelta por la llave y la guarda. Puede lanzar: quien la llama
 * cierra el intento.
 *
 * El código se cambia con la app de Meta que después firma cada petición: la de
 * `secretoAppWhatsApp()` en WhatsApp y la de `secretoAppMeta()` en Instagram y
 * Messenger. Y la llave se cifra (`cifrarLlave`) con la fila, la tienda y la red, que
 * es con lo que se abre.
 */
export async function canjearEnMeta(vuelta: IntentoDeVuelta, codigo: string): Promise<CanjeEnMeta> {
  void vuelta;
  void codigo;
  return { motivo: "meta_no_responde" };
}
