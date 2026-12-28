/** El total del mes en su recuadro del panel: con millones, en un teléfono no cabe al tamaño de siempre. */
export function tamanoDelTotal(total: string | null): string {
  const letras = total?.length ?? 0;
  if (letras > 11) return "text-xl max-[360px]:text-lg";
  if (letras > 8) return "text-2xl max-[360px]:text-xl";
  return "text-3xl";
}
