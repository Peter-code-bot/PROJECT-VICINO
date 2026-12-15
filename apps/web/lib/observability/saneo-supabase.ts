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
 * Para extenderlo basta una linea por tabla o por RPC. La del OCR, cuando exista
 * su migracion, deberia ir con TODAS_LAS_COLUMNAS: guarda indicadores de un
 * documento de identidad y nada de eso tiene que estar en Sentry.
 *
 * Va `as const` para que saneo-supabase.test.ts compruebe al compilar que cada
 * nombre existe en los tipos de la base: una errata dejaria pasar el dato. Esa
 * prueba no avisa de lo que falta: una RPC nueva (o su version _vN) o un
 * argumento nuevo con datos de persona necesita aqui su linea.
 */
export const COLUMNAS_REDACTADAS = {
  // ai_analysis_raw guarda la nota completa del modelo, con el nombre leido de
  // la INE y observaciones libres; university_name es la universidad declarada.
  seller_verification: ["ai_analysis_raw", "university_name"],
  // fcm_token es la direccion con la que FCM entrega avisos a ese telefono; la
  // escribe usePushNotifications. El null del cierre de sesion pasa tal cual.
  profiles: ["fcm_token"],
  // Registro de Apple Wallet (/api/wallet/apple/v1/devices/...). push_token es la
  // direccion con la que APNs avisa a ese telefono. device_library_identifier lo
  // identifica de forma estable y es la unica llave de la ruta que lista sus
  // pases. Para diagnosticar queda pass_id.
  apple_device_registrations: ["push_token", "device_library_identifier"],

  // Argumentos de RPC: la clave es el nombre de la funcion. Se tacha lo que
  // identifica o contacta a la persona (nombre, @usuario, correo, enlaces, foto,
  // IP), el texto de su perfil, lo que escribe en privado a otra persona y lo que
  // el equipo escribe sobre ella. Se deja lo que diagnostica: ids, pasos, tipos
  // y montos.
  registration_email_exists: ["p_email"],
  update_profile_and_pause_products: [
    "p_nombre", "p_bio", "p_foto", "p_ubicacion", "p_nombre_negocio", "p_descripcion_negocio",
  ],
  guardar_enlaces_negocio: ["p_enlaces"],
  set_username: ["p_username"],
  // Las sugerencias salen del correo y del nombre de la persona.
  consultar_usuarios_onboarding: ["p_username", "p_sugerencias"],
  guardar_paso_onboarding_v2: [
    "p_username", "p_nombre", "p_bio", "p_foto", "p_nombre_negocio", "p_descripcion_negocio",
  ],
  // p_fields lleva un dato del perfil por llamada (nombre, @usuario, bio, foto...).
  guardar_checkpoint_onboarding_v3: ["p_fields"],
  activar_modo_vendedor: ["p_nombre_negocio", "p_descripcion_negocio", "p_foto"],
  registrar_consentimiento_biometrico: ["p_ip"],
  iniciar_confirmacion_venta: ["p_notas"],
  responder_intencion_compra: ["p_notas"],
  solicitar_union_comunidad: ["p_mensaje"],
  reject_verification_atomic: ["p_note"],
  // El aviso del rechazo repite la nota del equipo.
  notify_user_as_staff: ["p_mensaje"],
  resolve_dispute_admin: ["p_nota"],

  // Texto libre que la persona escribe para otros: suele traer telefono, WhatsApp
  // o direccion y no sirve para diagnosticar. Quedan el nombre de la comunidad,
  // que nombra a un grupo y dice cual fallo, y las rutas de las imagenes.
  publicar_en_comunidad: ["p_texto"],
  publicar_resena_local: ["p_comentario"],
  create_purchase_request_v2: ["request_title", "request_description"],
  fundar_comunidad_v2: ["p_descripcion"],
  editar_descripcion_comunidad: ["p_descripcion"],
  // El vendedor explica por que revierte un sello: puede nombrar al cliente.
  loyalty_revertir_evento: ["p_motivo"],
  // Lo escribe el vendedor para sus clientes; en las condiciones cabe un WhatsApp
  // o una direccion. Cada vendedor tiene un solo programa vivo: el nombre no dice
  // cual fallo.
  loyalty_programa_guardar: ["p_nombre", "p_premio", "p_condiciones"],
} as const satisfies ReglasDeRedaccion;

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
