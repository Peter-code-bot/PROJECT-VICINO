/**
 * Los FILTROS de una consulta a PostgREST llevan el mismo dato que su cuerpo:
 * `.eq("columna", valor)` llega como "eq(columna, valor)" en `db.query` del
 * span y en `contexts.supabase.query` del error, y la integracion de Sentry
 * (@supabase/sentry-js-integration 0.3.0: common.js,
 * translateFiltersIntoMethods) no los pasa por sanitizeBody ni ofrece un
 * sanitize para ellos. saneo-ubicacion.ts los pasa por aqui en beforeSend,
 * beforeSendTransaction, beforeSendSpan y beforeBreadcrumb, con las reglas del
 * cuerpo (COLUMNAS_REDACTADAS, saneo-supabase.ts). Queda la columna y el
 * operador; sale el valor.
 *
 * - Cuenta el nombre de columna de CUALQUIER regla, no solo el de la tabla de
 *   la consulta: el error no dice de que tabla era, y un filtro sobre una
 *   tabla embebida ("seller_verification.university_name" desde otra tabla)
 *   tambien lleva el dato. Una columna de otra tabla con el mismo nombre solo
 *   pierde un valor de diagnostico.
 * - Una tabla con TODAS_LAS_COLUMNAS pierde el valor de todos sus filtros, pero
 *   solo donde se sabe la tabla: el span (`db.table`). El error y la miga no la
 *   traen, asi que la primera tabla con esa regla (la del OCR) tendra que
 *   cubrir tambien sus filtros en el error.
 * - Comprobar un nulo (is.null, not.is.null) pasa tal cual, como en el cuerpo.
 */

import { sanearConsultaPostgrest } from "./saneo-coordenadas";
import { COLUMNAS_REDACTADAS, TODAS_LAS_COLUMNAS, type ReglasDeRedaccion } from "./saneo-supabase";

type Regla = ReglasDeRedaccion[string];

export interface OpcionesDeFiltros {
  /** `db.table` del span: la tabla o la RPC de la consulta, si se sabe. */
  tabla?: string;
  /** Evento del panel de admin: sale el valor de todos los filtros. */
  todos?: boolean;
}

export type SanearFiltros = (consulta: unknown, opciones?: OpcionesDeFiltros) => unknown;

export function crearSanearFiltros(reglas: ReglasDeRedaccion): SanearFiltros {
  // Map y no indexar el objeto: una tabla llamada "constructor" no debe leer Object.prototype.
  const porTabla = new Map<string, Regla>(Object.entries(reglas));
  const columnas = new Set(
    Array.from(porTabla.values()).flatMap((regla) =>
      regla === TODAS_LAS_COLUMNAS ? [] : regla.map((columna) => columna.toLowerCase()),
    ),
  );
  const esColumnaRedactada = (columna: string): boolean => columnas.has(columna.toLowerCase());
  return (consulta, { tabla, todos = false } = {}) =>
    sanearConsultaPostgrest(consulta, {
      todos: todos || (tabla !== undefined && porTabla.get(tabla) === TODAS_LAS_COLUMNAS),
      esColumnaRedactada,
    });
}

export const sanearFiltrosSupabase: SanearFiltros = crearSanearFiltros(COLUMNAS_REDACTADAS);
