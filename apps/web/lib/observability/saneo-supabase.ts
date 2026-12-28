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

import { REDACTADO, esClaveDeUbicacion, podriaUnirCuentas, redactarCoordenadas } from "./saneo-coordenadas";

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
 * nombre existe en los tipos de la base: una errata dejaria pasar el dato.
 * saneo-supabase-cobertura.test.ts falla si apps/web llama una RPC (o su
 * version _vN) o escribe una tabla que no tienen aqui su linea ni estan en su
 * lista sin datos de persona. Ninguna de las dos ve un argumento o una columna
 * nuevos en una RPC o una tabla que ya tienen su linea: eso se revisa en el PR
 * que los agrega.
 */
export const COLUMNAS_REDACTADAS = {
  // ai_analysis_raw guarda la nota completa del modelo, con el nombre leido de
  // la INE y observaciones libres; university_name es la universidad declarada;
  // reviewer_note es la nota del equipo al rechazar (hoy la escribe
  // rechazar_verificacion_con_fotos, cuyo p_note ya sale tachado).
  seller_verification: ["ai_analysis_raw", "university_name", "reviewer_note"],
  // El token de un enlace de invitacion abre la comunidad a quien lo tenga.
  // canjear responde P0002 a cada enlace caducado o revocado, y la integracion
  // captura ese error con el cuerpo: sin estas tres lineas, el token iria en
  // contexts.supabase.body.
  canjear_invitacion_comunidad: ["p_token"],
  vista_invitacion_comunidad: ["p_token"],
  invitacion_pide_aprobacion: ["p_token"],
  // Lo que alguien busca puede decir donde vive o a que se dedica.
  buscar_comunidades: ["p_texto"],
  buscar_comunidades_admin: ["p_texto"],
  // El cursor del directorio de comercios es el nombre visible del ultimo
  // comercio de la pagina: nombra a una persona o a su negocio.
  comercios_de_comunidad: ["p_despues_nombre"],
  crear_evento_comunidad: ["p_descripcion", "p_lugar_direccion"],
  editar_evento_comunidad: ["p_descripcion", "p_lugar_direccion"],
  // p_abierto es el evento entero, con su descripcion y su direccion.
  editar_evento_comunidad_v2: ["p_abierto", "p_descripcion", "p_lugar_direccion"],
  // fcm_token es la direccion con la que FCM entrega avisos a ese telefono; la
  // escribe usePushNotifications. El null del cierre de sesion pasa tal cual.
  // Lo demas identifica o contacta a la persona, como en los argumentos de las
  // RPC del perfil. Hoy la app solo escribe aqui, ademas, la foto
  // (avatar-with-upload); con la lista entera un .update() nuevo del perfil ya
  // sale tachado. Quedan las listas cerradas, las banderas y los pasos.
  profiles: [
    "fcm_token",
    "foto", "nombre", "display_name", "username", "email", "telefono", "whatsapp_numero", "bio",
    "nombre_negocio", "descripcion_negocio", "rfc",
    "instagram_usuario", "tiktok_usuario", "x_usuario", "telegram_usuario", "threads_usuario",
    "pinterest_usuario", "facebook_ruta", "linkedin_ruta", "youtube_ruta",
    "google_maps_url", "google_resenas_url",
  ],
  // Registro de Apple Wallet (/api/wallet/apple/v1/devices/...). push_token es la
  // direccion con la que APNs avisa a ese telefono. device_library_identifier lo
  // identifica de forma estable y es la unica llave de la ruta que lista sus
  // pases. Para diagnosticar queda pass_id.
  apple_device_registrations: ["push_token", "device_library_identifier"],

  // Escrituras con .from() (insert, update y upsert de un objeto). La regla tacha
  // la columna entera aunque sea un objeto: la integracion solo ve las claves de
  // primer nivel. Se tacha lo que una persona escribe a otra o sobre otra y lo
  // que el equipo escribe sobre ella; se deja lo que diagnostica: ids, estados,
  // montos y rutas de imagenes.
  // El texto del chat, lo mas privado de la app. Los adjuntos son rutas con ids.
  messages: ["texto"],
  // Las respuestas rapidas del chat: suelen traer un telefono, una direccion o una cuenta para pagar.
  respuestas_rapidas: ["nombre", "texto"],
  // Lo que quien vende apunta de un cliente.
  fichas_de_cliente: ["etiquetas", "recordar_que"],
  // metadata lleva la nota del equipo al rechazar una verificacion y el folio de
  // la denuncia ante la autoridad. Quedan action, target_type y target_id.
  audit_log: ["metadata"],
  // La denuncia que escribe quien reporta y lo que anota el equipo al resolverla.
  reports: ["description", "resolution_notes"],
  critical_reports: ["notes", "authority_notification_reference"],
  // Lo que se escribe para otros: suele traer un telefono o una direccion.
  reviews: ["comentario", "respuesta"],
  request_responses: ["message_offer"],
  // La app solo la cierra. Lo mismo que se tacha en create_purchase_request_v2.
  purchase_requests: ["title", "description"],
  // Lo que se escriben comprador y vendedor al agendar y al cancelar una venta.
  appointments: ["notes"],
  sale_confirmations: ["cancel_reason", "notas"],
  // Como en las comunidades, el titulo se queda: nombra el producto y dice cual
  // fallo. La descripcion (y su traduccion) es texto libre para otros.
  products_services: ["descripcion", "descripcion_en"],
  // La app solo los marca leidos; los crea la base. El mensaje nombra a la otra
  // persona; el titulo es una plantilla y data lleva ids y fechas.
  notifications: ["mensaje"],
  // La llave con la que el pase se identifica ante el servicio web de Apple
  // Wallet: con ella se pide el pase. Hoy ningun .from() la escribe.
  wallet_passes: ["authentication_token"],

  // Argumentos de RPC: la clave es el nombre de la funcion. Se tacha lo que
  // identifica o contacta a la persona (nombre, @usuario, correo, enlaces, foto,
  // IP), el texto de su perfil, lo que escribe en privado a otra persona y lo que
  // el equipo escribe sobre ella. Se deja lo que diagnostica: ids, pasos, tipos
  // y montos.
  registration_email_exists: ["p_email"],
  update_profile_and_pause_products: [
    "p_nombre", "p_bio", "p_foto", "p_ubicacion", "p_nombre_negocio", "p_descripcion_negocio",
  ],
  // El parche incluye los valores personales y del negocio; se tacha completo.
  guardar_edicion_perfil: ["p_cambios"],
  guardar_enlaces_negocio: ["p_enlaces"],
  // Estos argumentos vinculan la misma interacción de compra con una ficha o chat.
  registrar_toque_compra_panel: ["p_clave", "p_producto_id"],
  registrar_chat_compra_panel: ["p_clave", "p_chat_id"],
  actualizar_presencia_panel: ["p_sesion_id"],
  registrar_interaccion_panel: ["p_sesion_id", "p_evento_id", "p_publicacion_id"],
  registrar_busqueda_categoria_panel: ["p_sesion_id", "p_categoria"],
  registrar_categoria_inicio_panel: ["p_sesion_id", "p_evento_id", "p_categoria"],
  obtener_sesiones_cuenta_panel: ["p_usuario"],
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
  // p_fotos lleva las rutas de las fotos de un documento de identidad, su tipo y la universidad.
  aprobar_verificacion_con_fotos: ["p_fotos"],
  rechazar_verificacion_con_fotos: ["p_note", "p_fotos"],
  moderate_resolve_report_atomic: ["p_notes"],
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
  // Pago al recibir: lo que el comprador escribe al reclamar y lo que el
  // vendedor contesta. Quedan el motivo (lista cerrada), los ids y las rutas de
  // las fotos (<chat>/<autor>/<uuid>.webp, como los adjuntos del chat).
  abrir_reclamo_orden: ["p_descripcion"],
  responder_reclamo_orden: ["p_respuesta"],
  // Panel /admin/pagos: la nota del admin explica la decision y puede nombrar a
  // las partes o citar lo que dijeron. Quedan los ids, la bandera, el resultado
  // o la accion (listas cerradas) y el monto en centavos (sin nombre al lado).
  pagos_habilitar_vendedor_piloto: ["p_nota"],
  pagos_desvincular_cuenta: ["p_nota"],
  pagos_reactivar_cuenta: ["p_nota"],
  resolver_reclamo_orden: ["p_nota"],
  pagos_resolver_captura_fallida: ["p_nota"],
  pagos_resolver_disputa: ["p_nota"],
  pagos_atender_alerta: ["p_nota"],
  pagos_pausar_todos: ["p_nota"],
  pagos_reanudar_todos: ["p_nota"],

  // Conectar una red desde «Mis redes». Los pases no llegan a la base, solo sus
  // huellas; aun asi salen, porque con una se sigue un intento de punta a punta (y
  // la del estado es la que va y vuelve de Meta). p_cuenta_id es la cuenta que la
  // persona eligio, sin confirmar. Quedan la tienda, la red y donde empezo.
  // Al guardar, ademas: la llave de su cuenta (cifrada, y aun asi sale), las cuentas
  // que compartio con su nombre, y el portafolio de su negocio. Quedan el intento, los
  // permisos, la configuracion con la que se pidieron y cuando vence.
  empezar_conexion_de_red: ["p_estado_hash", "p_inicio_hash"],
  abrir_conexion_de_red: ["p_estado_hash", "p_navegador_hash", "p_inicio_hash"],
  recibir_vuelta_de_red: ["p_estado_hash", "p_navegador_hash"],
  cancelar_conexion_de_red: ["p_navegador_hash"],
  guardar_llave_de_red: ["p_llave_id", "p_llave_cifrada", "p_opciones", "p_comprobante_hash", "p_negocio_meta_id"],
  ver_conexion_de_red: ["p_comprobante_hash"],
  terminar_conexion_de_red: ["p_comprobante_hash", "p_cuenta_id"],

  // Bandeja de WhatsApp (PR #98). El cuerpo del webhook trae los mensajes, los
  // numeros y los nombres de perfil de los clientes del negocio; p_texto es lo
  // que el negocio les responde. El wamid de WhatsApp lleva codificado el numero
  // del cliente y el detalle de error de Meta puede repetirlo. numero_mostrado
  // es el telefono del negocio. Quedan la firma, los ids y el codigo de error.
  ingerir_webhook_whatsapp: ["p_cuerpo"],
  preparar_envio_whatsapp: ["p_texto"],
  cerrar_envio_whatsapp: ["p_wamid", "p_error_detalle"],
  conectar_canal_whatsapp: ["p_numero_mostrado"],
  // Bandeja de Instagram y Messenger: lo mismo. El mid lleva dentro ids de la
  // platica, y p_nombre y p_usuario son los del cliente. Quedan los ids de la
  // cuenta y de la pagina del negocio, que son publicos.
  ingerir_webhook_meta: ["p_cuerpo"],
  preparar_envio_meta: ["p_texto"],
  cerrar_envio_meta: ["p_mid", "p_error_detalle"],
  guardar_perfil_conversacion_meta: ["p_nombre", "p_usuario"],
  conectar_canal_meta: ["p_nombre_mostrado"],
  // La llave de una cuenta que conecto el vendedor. Viene cifrada en la respuesta,
  // que la integracion no adjunta. Quedan la red, la cuenta y lo que se anoto.
  leer_llave_de_red: ["p_negocio_id"],
  anotar_conexion_de_red: ["p_llave_id"],
  anotar_numero_en_la_nube: ["p_llave_id"],
  recifrar_llave_de_red: ["p_llave_id", "p_anterior", "p_nueva"],
  // Los avisos de Meta sobre una persona: su numero para esta app es un dato personal.
  // El codigo es con el que ve como va su solicitud. Queda cuando lo firmo Meta.
  anotar_usuario_de_llave: ["p_llave_id", "p_usuario_meta_id"],
  quitar_permiso_de_meta: ["p_usuario_meta_id"],
  pedir_borrado_de_meta: ["p_usuario_meta_id"],
  ver_solicitud_de_borrado: ["p_codigo"],
  // Atenderla desde el panel: ese codigo, y la palabra que la persona mando en su conversacion.
  cerrar_solicitud_de_borrado: ["p_codigo"],
  buscar_conversacion_para_vaciar: ["p_palabra"],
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

const sinDatosDePersona = crearSanitizeBody(COLUMNAS_REDACTADAS);

/** Con la bandeja unificada encendida, ademas sale lo que lleve un UUID, como en los filtros (podriaUnirCuentas). */
export const sanitizeBodySupabase: SanitizeBody = (tabla, clave, valor) => {
  const limpio = sinDatosDePersona(tabla, clave, valor);
  return podriaUnirCuentas(limpio) ? REDACTADO : limpio;
};
