/**
 * Cuánto puede pesar la primera visita. Lo usa tests/primera-visita.spec.ts con la app compilada.
 *
 * `pesaba` son los kB que imprimió esa misma prueba en la revisión automática («Primera visita en Chrome»,
 * renglones [medida]), nunca un cálculo aparte: el tope es eso más 10 %.
 *
 * Para subirlo a propósito, cambia `pesaba` por lo que diga el error y explica en el commit qué lo hizo crecer.
 *
 * Vive aquí y no en tests/helpers porque playwright.config.ts barre esa carpeta y tomaría su prueba por una de navegador.
 */
interface Medida { pesaba: number | null; cuenta: string }

export const MEDIDAS: Record<"Entrar" | "Inicio", Medida> = {
  // De «[medida] pagina: … archivos, … kB».
  Entrar: { pesaba: null, cuenta: "la página sin comprimir y lo demás como llega por la red" },
  // De «[medida] Inicio, sin comprimir: … archivos de codigo, … kB», la primera cifra en kB.
  Inicio: { pesaba: null, cuenta: "su código, sin comprimir" },
};

/** Se detiene si la pantalla pesa más de 10 % arriba de lo anotado, o si nadie ha anotado cuánto pesa. */
export function revisarPeso(pantalla: keyof typeof MEDIDAS, ahora: number, medidas: Record<keyof typeof MEDIDAS, Medida> = MEDIDAS): void {
  const { pesaba, cuenta } = medidas[pantalla];
  const anotar = `pon MEDIDAS.${pantalla}.pesaba = ${ahora} en apps/web/lib/pruebas/tope-de-peso.ts`;
  if (pesaba === null) throw new Error(`Falta anotar cuánto pesa ${pantalla} (${cuenta}): ${anotar}.`);
  const tope = Math.round(pesaba * 1.1);
  if (ahora <= tope) return;
  throw new Error(
    `${pantalla} pesa de más (${cuenta}): pesaba ${pesaba} kB, ahora pesa ${ahora} kB y el tope es ${tope} kB. ` +
    `Busca qué se importó de más. Si creció a propósito, ${anotar} y di por qué en el commit.`,
  );
}
