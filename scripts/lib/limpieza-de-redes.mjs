/**
 * Lo que se le pregunta a la base para saber si la limpieza de «Mis redes» funciona. Lo usa scripts/check-limpieza-de-redes.mjs.
 *
 * limpiar_mis_redes (20261231001100) borra de madrugada lo que una tienda, o alguien desde Meta, pidio que se borrara. Corre entera
 * dentro de la base y en una sola transaccion: si falla no borra nada, y eso solo queda escrito en cron.job_run_details.
 *
 * El error de la base no se pide: el registro del flujo es publico, y un error puede traer el dato que lo causo.
 */

/**
 * De la ultima corrida que termino, no de la que va a medias: esa no dice nada, y callaria la falla de la anterior. Si nunca ha
 * corrido no hay falla: es lo normal entre que se aplica la migracion y la primera madrugada.
 */
const TAREA = `
  SELECT j.jobid IS NOT NULL AS programada,
         u.status = 'failed' AS fallo,
         u.start_time < now() - interval '2 days' AS parada
    FROM (SELECT to_regprocedure('redes_privadas.limpiar_mis_redes(integer)') AS funcion) f
    LEFT JOIN cron.job j ON j.jobname = 'limpiar-mis-redes'
    LEFT JOIN LATERAL (
           SELECT status, start_time FROM cron.job_run_details
            WHERE jobid = j.jobid AND status IN ('succeeded', 'failed')
            ORDER BY runid DESC LIMIT 1) u ON true
   WHERE f.funcion IS NOT NULL;`;

/**
 * Aunque la tarea diga que termino. Desde cortada_at y no desde recibida_at: si no se encontro nada suyo, el equipo busca su cuenta y
 * repite la solicitud, y es hasta entonces cuando le toca a la tarea.
 */
const SOLICITUDES = `
  SELECT EXISTS (
           SELECT 1 FROM redes_privadas.solicitudes_de_borrado
            WHERE encontrada AND terminada_at IS NULL AND cortada_at < now() - interval '2 days') AS atrasadas;`;

/** Por que se avisa. Sin fechas ni cuentas: de cada frase sale su huella, y la misma falla tiene que dar la misma. */
export const MOTIVOS = {
  sinTarea: 'La tarea limpiar-mis-redes no esta en pg_cron: no se borra nada.',
  fallo: 'La ultima corrida fallo: esa vez no se borro nada.',
  parada: 'Lleva mas de dos dias sin terminar una corrida.',
  atrasada: 'Hay una solicitud de borrado con cuentas encontradas que sigue abierta despues de dos dias.',
};

/**
 * Los motivos que hay ahora, o null si la migracion no esta aplicada.
 * @param {(sql: string) => Promise<Record<string, unknown>[]>} consultar
 * @returns {Promise<string[] | null>}
 */
export const revisarLimpieza = async (consultar) => {
  const [tarea] = await consultar(TAREA);
  if (!tarea) return null;
  const [{ atrasadas }] = await consultar(SOLICITUDES);
  return [
    ...(tarea.programada ? [] : [MOTIVOS.sinTarea]),
    ...(tarea.fallo ? [MOTIVOS.fallo] : []),
    ...(tarea.parada ? [MOTIVOS.parada] : []),
    ...(atrasadas ? [MOTIVOS.atrasada] : []),
  ];
};
