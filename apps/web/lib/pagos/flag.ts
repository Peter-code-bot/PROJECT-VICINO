/**
 * Interruptor de la web para Pago al recibir.
 *
 * Apagado si la variable falta o trae cualquier cosa que no sea "true": un
 * despliegue sin configurar no muestra nada. Las Edge Functions tienen su
 * propio interruptor (PAGOS_HABILITADO) y la base, la lista del piloto.
 */
export function pagosHabilitado(): boolean {
  return process.env.NEXT_PUBLIC_PAGOS_HABILITADO === "true";
}
