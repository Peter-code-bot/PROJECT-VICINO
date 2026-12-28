import type { OrdenPagoVista, ReclamoVista } from "./tipos";

/**
 * Lo devuelto de una venta que se cobro con Pago al recibir. La venta no cambia por un reembolso: en la base sigue
 * `completed` (B17), asi que quien la llame «completada» o sume lo vendido tiene que mirar esto. Manda el monto y no
 * el estado de la orden, que no siempre pasa a «reembolsada». En centavos, como todo lo de pagos.
 */
export interface Reembolso {
  devuelto: number;
  /** Lo que se quedo quien vende. Con cero se devolvio entera. */
  queda: number;
}

/** Por venta, solo las que tienen algo devuelto. */
export type Reembolsos = Readonly<Record<string, Reembolso>>;

type Venta = { id: string; status: string; modo_cobro: string };

export function reembolsoDe(orden: Pick<OrdenPagoVista, "monto_capturado" | "monto_reembolsado"> | null | undefined): Reembolso | null {
  if (!orden || orden.monto_reembolsado === 0) return null;
  return { devuelto: orden.monto_reembolsado, queda: orden.monto_capturado - orden.monto_reembolsado };
}

/**
 * Lo que lleva devuelto la orden, si no es lo que se decidio en su reclamo: una disputa del banco pudo regresar parte o
 * todo. Es de toda la orden, no solo de ese reclamo. `null` si coincide, si aun no se mueve el dinero o si no se sabe.
 */
export function regresoOtro(orden: OrdenPagoVista, reclamo: ReclamoVista | null): number | null {
  if (orden.estado === "en_disputa" || orden.monto_reembolsado === 0) return null;
  const decidido = reclamo?.resultado === "reembolso_total" ? orden.monto_capturado : reclamo?.resultado === "reembolso_parcial" ? reclamo.monto_reembolso : null;
  return decidido === null || decidido === orden.monto_reembolsado ? null : orden.monto_reembolsado;
}

/** Si alguna pudo devolverse y no se sabe: solo las cobradas con tarjeta tienen orden. `null` es que no se pudo leer. */
export function faltaSaber(ventas: readonly Venta[], reembolsos: Reembolsos | null): boolean {
  return reembolsos === null && ventas.some((venta) => venta.status === "completed" && venta.modo_cobro === "protegido");
}

/**
 * Las completadas sin las que se devolvieron enteras; `null` si no se sabe cuantas fueron. No baja de cero: el contador
 * del perfil no suma las ventas de las cuentas internas, y una de esas tambien se puede devolver.
 */
export function sinDevueltas(completadas: number, reembolsos: Reembolsos | null): number | null {
  return reembolsos && Math.max(0, completadas - Object.values(reembolsos).filter(({ queda }) => queda === 0).length);
}

/** Lo vendido, en pesos: de lo devuelto cuenta lo que quedo. `null` si el total podria ser falso. */
export function totalVendido(ventas: ReadonlyArray<Venta & { precio_acordado: number }>, reembolsos: Reembolsos | null): number | null {
  if (faltaSaber(ventas, reembolsos)) return null;
  return ventas.reduce((suma, venta) => {
    const reembolso = reembolsos?.[venta.id];
    return suma + (reembolso ? reembolso.queda / 100 : Number(venta.precio_acordado));
  }, 0);
}
