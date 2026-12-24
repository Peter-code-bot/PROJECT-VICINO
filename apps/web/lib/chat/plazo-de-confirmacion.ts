/**
 * expire_stale_confirmations (20261222120000) cierra la venta que nadie confirmo en este tiempo, y
 * avisar_ventas_por_confirmar (20261227000300) dice esta misma hora al recordarla.
 */
export const HORAS_PARA_CONFIRMAR = 72;

/** Hasta cuando se puede confirmar una venta que se propuso en `propuestaAt`. */
export function confirmarAntesDe(propuestaAt: string): string {
  return new Date(Date.parse(propuestaAt) + HORAS_PARA_CONFIRMAR * 3_600_000).toISOString();
}
