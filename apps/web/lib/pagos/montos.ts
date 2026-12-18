/**
 * Montos de Pago al recibir: centavos enteros (MXN) en todo el sistema. La web
 * solo los muestra; nunca manda un monto que la base vaya a cobrar. La unica
 * conversion de pesos a centavos es la del admin para un reembolso parcial, y
 * va con aritmetica de texto: 150.55 * 100 en coma flotante no da 15055.
 */

const MAX_DIGITOS_PESOS = 9; // hasta $999,999,999.99: lejos del limite de Number y de integer.

/** 15000 -> "$150.00"; 150000 -> "$1,500.00". */
export function formatearCentavos(c: number): string {
  if (!Number.isSafeInteger(c)) return "$—";
  const signo = c < 0 ? "-" : "";
  const absoluto = Math.abs(c);
  const pesos = Math.floor(absoluto / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const centavos = (absoluto % 100).toString().padStart(2, "0");
  return `${signo}$${pesos}.${centavos}`;
}

/**
 * "150.5" -> 15050; "150" -> 15000; "0.07" -> 7. Devuelve null con mas de dos
 * decimales ("1.234"), separadores de miles, signo, exponentes o texto vacio:
 * en un monto que mueve dinero, lo ambiguo se rechaza en vez de adivinarse.
 */
export function pesosACentavos(s: string): number | null {
  const texto = s.trim();
  const partes = new RegExp(`^(\\d{1,${MAX_DIGITOS_PESOS}})(?:\\.(\\d{1,2}))?$`).exec(texto);
  if (!partes) return null;
  const pesos = Number(partes[1]);
  const centavos = Number((partes[2] ?? "").padEnd(2, "0"));
  return pesos * 100 + centavos;
}
