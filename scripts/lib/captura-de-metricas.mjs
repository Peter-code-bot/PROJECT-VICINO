/**
 * Lo que se le pregunta a la base para saber si la captura de metricas de comportamiento falla. Lo usa
 * scripts/check-captura-de-metricas.mjs.
 *
 * Un fallo de la captura nunca detiene un mensaje, un favorito ni una venta: solo suma uno en metricas_privadas.salud (20261202120000).
 * Con uno basta para avisar: el reporte de esos dias ya no sale.
 */

/** Tambien ayer: lo que falle a las 23:50 lo ve la corrida del dia siguiente. */
const FALLAS = `
  SELECT metrica, bool_or(dia = hoy) AS de_hoy
    FROM metricas_privadas.salud, (SELECT (now() AT TIME ZONE 'America/Mexico_City')::date AS hoy) h
   WHERE fallos > 0 AND dia >= hoy - 1
   GROUP BY metrica ORDER BY metrica;`;

/**
 * Que se dejo de contar, y si hoy ha vuelto a pasar.
 * @param {(sql: string) => Promise<Record<string, unknown>[]>} consultar
 * @returns {Promise<{ metrica: string, deHoy: boolean }[]>}
 */
export const revisarCaptura = async (consultar) =>
  (await consultar(FALLAS)).map(({ metrica, de_hoy }) => ({ metrica: String(metrica), deHoy: de_hoy === true }));
