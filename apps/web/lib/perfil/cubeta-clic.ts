import { cubetaPorIp } from "@/lib/cubeta-ip";

/**
 * Identificador de la cubeta del freno para un clic a un enlace del negocio.
 *
 * Con sesion es el id de usuario, como en el resto de limitadores del repo.
 * Sin sesion es un resumen de la IP con la fecha del dia, nunca la IP: el
 * mismo que usa el webhook de WhatsApp, con la sal de VICINO_SAL_CUBETAS si
 * esta puesta (lib/cubeta-ip.ts).
 */
export function cubetaDeClic(entrada: { userId: string | null; ip: string; dia: string }): string {
  if (entrada.userId) return `clic:${entrada.userId}`;
  return cubetaPorIp("clic-ip", entrada.ip, entrada.dia);
}
