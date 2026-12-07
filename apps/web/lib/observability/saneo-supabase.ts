/**
 * `sanitizeBody` para @supabase/sentry-js-integration: columnas (y argumentos
 * de RPC) cuyo valor no debe salir hacia Sentry dentro del cuerpo de una
 * peticion a PostgREST.
 *
 * Como viaja hoy el cuerpo (leido en node_modules/@supabase/sentry-js-integration
 * 0.3.0; la firma esta en index.d.ts:11 y el uso en v8.js):
 * - La opcion es `sanitizeBody(table, key, value)`. Se llama una vez por cada
 *   clave de PRIMER nivel del cuerpo, y solo si el cuerpo es un objeto plano
 *   (v8.js:125-133; un insert de varias filas, que es un array, no se adjunta
 *   nunca). Lo que devuelve sustituye al valor en la copia que se manda. Por
 *   eso el valor se recorre entero: search_map_publications_v1 recibe un solo
 *   argumento, p_query, con bounds y center DENTRO.
 * - `table` es el ultimo segmento de la ruta de PostgREST (v8.js:115): el
 *   nombre de la tabla en .from(), y el de la funcion en .rpc(), cuyos
 *   argumentos tambien llegan aqui como cuerpo.
 * - Esa copia va al atributo `db.body` del span (v8.js:164-166) y a
 *   `contexts.supabase.body` del error que la integracion captura cuando
 *   PostgREST responde con error (v8.js:191-203). En el navegador el span
 *   viaja tal cual dentro de la transaccion; en el servidor OpenTelemetry
 *   descarta los atributos que son objetos. En los dos, el error se normaliza
 *   a profundidad 3: un texto de primer nivel (como university_name) llega
 *   completo y un objeto (como ai_analysis_raw) llega como "[Object]" mientras
 *   nadie suba normalizeDepth.
 * - Los FILTROS no pasan por aqui: van en `db.query` ("gte(ubicacion_lat,
 *   19.04)") y los sanea saneo-ubicacion.ts en beforeSend y
 *   beforeSendTransaction, que ademas vuelve a pasar `db.body` por
 *   redactarCoordenadas por si alguna integracion llega sin este sanitizeBody.
 *
 * Un null, undefined o booleano pasa tal cual: no lleva dato y sirve para
 * diagnosticar.
 */

import { REDACTADO, esClaveDeUbicacion, redactarCoordenadas } from "./saneo-coordenadas";

export { REDACTADO } from "./saneo-coordenadas";

/** Para tablas en las que ninguna columna debe viajar (p. ej. la futura del OCR). */
export const TODAS_LAS_COLUMNAS = "*";

type Regla = readonly string[] | typeof TODAS_LAS_COLUMNAS;

/** Nombre de la tabla (o de la funcion RPC) -> columnas a redactar. */
export type ReglasDeRedaccion = Readonly<Record<string, Regla>>;

/**
 * Para extenderlo basta una linea por tabla. La del OCR, cuando exista su
 * migracion, deberia ir con TODAS_LAS_COLUMNAS: guarda indicadores de un
 * documento de identidad y nada de eso tiene que estar en Sentry.
 */
export const COLUMNAS_REDACTADAS: ReglasDeRedaccion = {
  // ai_analysis_raw guarda la nota completa del modelo, con el nombre leido de
  // la INE y observaciones libres; university_name es la universidad declarada.
  seller_verification: ["ai_analysis_raw", "university_name"],
  // El token de un enlace de invitacion abre la comunidad a quien lo tenga.
  // canjear responde P0002 a cada enlace caducado o revocado, y la integracion
  // captura ese error con el cuerpo: sin estas dos lineas, el token iria en
  // contexts.supabase.body.
  canjear_invitacion_comunidad: ["p_token"],
  vista_invitacion_comunidad: ["p_token"],
};

/**
 * Coordenadas, en CUALQUIER tabla o RPC y a cualquier profundidad. Ya no es una
 * lista cerrada: la clave se reconoce por sus palabras (esClaveDeUbicacion),
 * asi que user_lat/user_lng (search_nearby_products_v4,
 * feed_nearby_requests_v2, nearby_request_categories, count_nearby_vendors),
 * p_lat/p_lng (descubrir_comunidades, fundar_comunidad_v2,
 * editar_centro_comunidad), p_user_lat (get_ranking_hiperlocal), request_lat
 * (create_purchase_request_v2), ubicacion_geo, bounds, center y los radios
 * salen sin tener que acordarse de cada RPC nueva.
 */
export type EsClaveGlobal = (clave: string) => boolean;

export type SanitizeBody = (tabla: string, clave: string, valor: unknown) => unknown;

export function crearSanitizeBody(
  reglas: ReglasDeRedaccion,
  esClaveGlobal: EsClaveGlobal = esClaveDeUbicacion,
): SanitizeBody {
  // Map y no indexar el objeto: una tabla llamada "constructor" no debe leer Object.prototype.
  const porTabla = new Map<string, Regla>(Object.entries(reglas));
  return (tabla, clave, valor) => {
    if (valor === null || valor === undefined) return valor;
    // La regla de una tabla redacta todo, booleanos incluidos ("curp_valida" ya dice algo).
    const regla = porTabla.get(tabla);
    if (regla !== undefined && (regla === TODAS_LAS_COLUMNAS || regla.includes(clave))) return REDACTADO;
    // Un booleano no puede llevar una posicion (ubicacion_publica: true sirve para diagnosticar).
    if (typeof valor === "boolean") return valor;
    if (esClaveGlobal(clave)) return REDACTADO;
    return redactarCoordenadas(valor);
  };
}

export const sanitizeBodySupabase: SanitizeBody = crearSanitizeBody(COLUMNAS_REDACTADAS);
