/** De cuántos días habla cada respuesta de get_booked_ranges: el pedido, el anterior y el siguiente. */
const DIAS_POR_PREGUNTA = 3;
/** Un mes por tanda: casi nunca hace falta la segunda. */
const DIAS_POR_TANDA = 30;

/**
 * El primero de `dias`, que van seguidos, en el que `hayLugar`; null si en ninguno.
 *
 * `leer` da las citas de un día y de sus dos vecinos: con los tres se sabe si el día está lleno, también cuando el
 * horario pasa de medianoche. Si una lectura falla, lanza: sin ella no se puede decir que no hay lugar.
 */
export async function primerDiaConLugar<Cita>(
  dias: readonly string[],
  leer: (dia: string) => Promise<readonly Cita[]>,
  hayLugar: (dia: string, citas: readonly Cita[]) => boolean,
): Promise<string | null> {
  for (let desde = 0; desde < dias.length; desde += DIAS_POR_TANDA) {
    const tanda = dias.slice(desde, desde + DIAS_POR_TANDA);
    // Y el último, para saber también de su día siguiente.
    const preguntas = tanda.filter((_, i) => i % DIAS_POR_PREGUNTA === 0 || i === tanda.length - 1);
    const citas = (await Promise.all(preguntas.map(leer))).flat();
    const dia = tanda.find((candidato) => hayLugar(candidato, citas));
    if (dia) return dia;
  }
  return null;
}
