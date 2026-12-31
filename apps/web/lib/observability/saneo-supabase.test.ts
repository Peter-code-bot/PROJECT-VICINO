import assert from "node:assert/strict";
import test from "node:test";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { supabaseIntegration } from "@supabase/sentry-js-integration";
import type { Database } from "@/types/database.types";
import {
  COLUMNAS_REDACTADAS,
  REDACTADO,
  TODAS_LAS_COLUMNAS,
  crearSanitizeBody,
  sanitizeBodySupabase,
} from "./saneo-supabase";

// Datos sinteticos: ninguna persona, documento ni universidad reales.
const UNIVERSIDAD = "Universidad Sintetica de Prueba";
const NOTA_IA = { nombre_en_documento: "PERSONA SINTETICA", observaciones: ["sintetica"], confianza_porcentaje: 50 };
/** Con formato de CURP y claves imposibles (ZZZZ, nacida en el extranjero): no es de nadie. */
const CURP_SINTETICA = ["ZZZZ", "000101", "X", "NE", "ZZZ", "0", "0"].join("");
const ID_FILA = "00000000-0000-4000-8000-000000000000";
/** Con la forma de un token de FCM (instancia:APA91b...) y relleno inventado: no es de ningun telefono. */
const TOKEN_PUSH = ["instancia-sintetica", `APA91b${"Z".repeat(64)}`].join(":");
/** Con la forma de un token de APNs (64 hexadecimales) e inventado: no es de ningun telefono. */
const TOKEN_APNS = "a1b2c3d4".repeat(8);
/** Con la forma del deviceLibraryIdentifier que Wallet pone en la ruta, inventado. */
const ID_DISPOSITIVO = "dispositivo-sintetico-wallet-0000";
const CORREO = "persona.sintetica@correo.invalid";
const NOMBRE = "Nombre Sintetico Apellido Inventado";
const USUARIO = "usuario_sintetico_prueba";
const BIO = "Bio sintetica, escribeme al 000 000 0000";
const FOTO = "https://sintetico.supabase.invalid/storage/v1/object/public/avatars/foto-sintetica.webp";
const UBICACION = "Calle Inventada 000, Colonia Sintetica";
const NEGOCIO = "Negocio Sintetico de Prueba";
const DESCRIPCION = "Descripcion sintetica: estamos en Calle Inventada 000";
/** 192.0.2.0/24 es el rango de documentacion (RFC 5737): no es la IP de nadie. */
const IP = "192.0.2.123";
const NOTA_PRIVADA = "Nota sintetica: nos vemos en Calle Inventada 000";
const NOTA_DEL_EQUIPO = "Nota sintetica del equipo sobre la persona";
const FOTOS_DE_IDENTIDAD = { selfie: { ruta: `${ID_FILA}/selfie-sintetica`, version: "2026-12-23T18:00:00.123Z" } };
/** Lo que la gente escribe para otros, con un telefono y una calle inventados. */
const TEXTO_LIBRE = "Texto sintetico: escribeme al 000 000 0000 o ven a Calle Inventada 000";

/** Con la forma de la huella de un pase (64 hexadecimales), inventadas: no son de ningun pase. */
const [HUELLA_DE_ESTADO, HUELLA_DE_INICIO, HUELLA_DE_NAVEGADOR, HUELLA_DE_COMPROBANTE] = ["1e57", "a1b0", "0e8a", "c0b4"].map((trozo) => trozo.repeat(16));

type CasoRpc = { tachar: Readonly<Record<string, unknown>>; dejar: Readonly<Record<string, unknown>> };

/**
 * Inventario de las RPC de apps/web que reciben datos de persona (6-dic-2026),
 * con lo que se tacha y lo que se deja para diagnosticar. Valores sinteticos.
 */
const RPC_CON_DATOS_DE_PERSONA: Readonly<Record<string, CasoRpc>> = {
  leer_llave_de_red: {
    tachar: { p_negocio_id: "00000000-0000-4000-8000-0000000000a1" },
    dejar: { p_red: "instagram", p_canal_id: ID_FILA },
  },
  anotar_conexion_de_red: {
    tachar: { p_llave_id: "00000000-0000-4000-8000-0000000000a2" },
    dejar: { p_conexion: "reconectar" },
  },
  anotar_numero_en_la_nube: {
    tachar: { p_llave_id: "00000000-0000-4000-8000-0000000000a2" },
    dejar: { p_sigue: false },
  },
  recifrar_llave_de_red: {
    tachar: {
      p_llave_id: "00000000-0000-4000-8000-0000000000a2",
      p_anterior: `v1.1.${"A".repeat(16)}.${"B".repeat(22)}.${"C".repeat(40)}`,
      p_nueva: `v1.2.${"D".repeat(16)}.${"E".repeat(22)}.${"F".repeat(40)}`,
    },
    dejar: {},
  },
  // Los avisos de Meta: de quien son, y el codigo de su solicitud.
  anotar_usuario_de_llave: {
    tachar: { p_llave_id: "00000000-0000-4000-8000-0000000000a2", p_usuario_meta_id: "000000000000003" },
    dejar: {},
  },
  quitar_permiso_de_meta: {
    tachar: { p_usuario_meta_id: "000000000000003" },
    dejar: { p_firmada_at: "2026-12-24T18:00:00.000Z" },
  },
  pedir_borrado_de_meta: {
    tachar: { p_usuario_meta_id: "000000000000003" },
    dejar: { p_firmada_at: "2026-12-24T18:00:00.000Z" },
  },
  ver_solicitud_de_borrado: { tachar: { p_codigo: "0a".repeat(16) }, dejar: {} },
  cerrar_solicitud_de_borrado: { tachar: { p_codigo: "0a".repeat(16) }, dejar: { p_actor_id: ID_FILA } },
  buscar_conversacion_para_vaciar: { tachar: { p_palabra: "jacaranda" }, dejar: { p_actor_id: ID_FILA } },
  registration_email_exists: { tachar: { p_email: CORREO }, dejar: {} },
  update_profile_and_pause_products: {
    tachar: {
      p_nombre: NOMBRE,
      p_bio: BIO,
      p_foto: FOTO,
      p_ubicacion: UBICACION,
      p_nombre_negocio: NEGOCIO,
      p_descripcion_negocio: DESCRIPCION,
    },
    // Los metodos de pago salen de una lista fija de chips: no son de la persona.
    dejar: { p_user_id: ID_FILA, p_es_vendedor: true, p_seller_type: "business", p_metodos_pago_aceptados: "Efectivo, Transferencia" },
  },
  guardar_edicion_perfil: {
    tachar: { p_cambios: { nombre: NOMBRE, bio: BIO, foto: FOTO, nombre_negocio: NEGOCIO } },
    dejar: {},
  },
  guardar_enlaces_negocio: {
    tachar: { p_enlaces: { whatsapp_numero: "+52 000 000 0000", instagram_usuario: "cuenta_sintetica_ig", facebook_messenger: true } },
    dejar: {},
  },
  registrar_toque_compra_panel: {
    tachar: { p_clave: "6cd578d2-ce3a-45e7-87a1-be0d552b1a48", p_producto_id: "fe97895a-731c-4496-9585-0cd36614dbc4" },
    dejar: {},
  },
  registrar_chat_compra_panel: {
    tachar: { p_clave: "6cd578d2-ce3a-45e7-87a1-be0d552b1a48", p_chat_id: "86ea5761-f7a0-4cb6-af27-e3469c425c83" },
    dejar: {},
  },
  actualizar_presencia_panel: {
    tachar: { p_sesion_id: "cc50b2b2-33af-4486-8e89-960d05582053" },
    dejar: { p_orden: 2, p_en_primer_plano: false },
  },
  registrar_interaccion_panel: {
    tachar: {
      p_sesion_id: "dbc6c62e-eae1-4c9c-9f71-f3326335ad42",
      p_evento_id: "cda73c21-491c-4fda-964c-b78196e9bb6e",
      p_publicacion_id: "4cbe8c37-2afc-47eb-9992-505419ef3043",
    },
    dejar: { p_evento: "inicio_abrir_ficha" },
  },
  registrar_busqueda_categoria_panel: {
    tachar: { p_sesion_id: "4eef2649-ab7d-42a1-b360-86a8416d268a", p_categoria: "servicios-hogar" },
    dejar: {},
  },
  registrar_categoria_inicio_panel: {
    tachar: {
      p_sesion_id: "4eef2649-ab7d-42a1-b360-86a8416d268a",
      p_evento_id: "cda73c21-491c-4fda-964c-b78196e9bb6e",
      p_categoria: "servicios-hogar",
    },
    dejar: {},
  },
  obtener_sesiones_cuenta_panel: {
    tachar: { p_usuario: "cuenta_sintetica_del_historial" },
    dejar: {},
  },
  set_username: { tachar: { p_username: USUARIO }, dejar: {} },
  // Las sugerencias salen del correo y del nombre de la persona.
  consultar_usuarios_onboarding: {
    tachar: { p_username: USUARIO, p_sugerencias: ["sugerencia_sintetica_uno", "sugerencia_sintetica_dos"] },
    dejar: {},
  },
  guardar_paso_onboarding_v2: {
    tachar: { p_username: USUARIO, p_nombre: NOMBRE, p_bio: BIO, p_foto: FOTO, p_nombre_negocio: NEGOCIO, p_descripcion_negocio: DESCRIPCION },
    dejar: {
      p_camino: "vender",
      p_paso: "perfil",
      p_intereses: ["comida"],
      p_categoria_negocio: "comida",
      p_seller_type: "business",
      p_metodos_pago_aceptados: "Efectivo",
    },
  },
  // p_fields lleva un dato del perfil por llamada (nombre, @usuario, bio, foto...).
  guardar_checkpoint_onboarding_v3: {
    tachar: { p_fields: { nombre: NOMBRE } },
    dejar: { p_operation_id: ID_FILA, p_expected_revision: 3, p_from_step: "nombre", p_next_step: "foto", p_camino: "explorar" },
  },
  activar_modo_vendedor: {
    tachar: { p_nombre_negocio: NEGOCIO, p_descripcion_negocio: DESCRIPCION, p_foto: FOTO },
    dejar: { p_categoria_negocio: "comida", p_seller_type: "business", p_metodos_pago_aceptados: "Efectivo" },
  },
  registrar_consentimiento_biometrico: {
    tachar: { p_ip: IP },
    dejar: { p_aviso_version: "2026-10-01", p_user_agent: "AgenteSintetico/1.0" },
  },
  iniciar_confirmacion_venta: {
    tachar: { p_notas: NOTA_PRIVADA },
    dejar: {
      p_chat_id: ID_FILA,
      p_producto_id: ID_FILA,
      p_revision_esperada: 1,
      p_clave: ID_FILA,
      p_precio: 150,
      p_cantidad: 2,
      p_tipo_entrega: "pickup",
      p_metodo_pago: "efectivo",
    },
  },
  responder_intencion_compra: {
    tachar: { p_notas: NOTA_PRIVADA },
    dejar: { p_message_id: ID_FILA, p_accion: "aceptar", p_precio: 150, p_cantidad: 1 },
  },
  solicitar_union_comunidad: { tachar: { p_mensaje: NOTA_PRIVADA }, dejar: { p_community_id: ID_FILA } },
  // Las rutas de las fotos de un documento de identidad.
  aprobar_verificacion_con_fotos: {
    tachar: { p_fotos: FOTOS_DE_IDENTIDAD },
    dejar: { p_verification_id: ID_FILA, p_user_id: ID_FILA },
  },
  rechazar_verificacion_con_fotos: {
    tachar: { p_note: NOTA_DEL_EQUIPO, p_fotos: FOTOS_DE_IDENTIDAD },
    dejar: { p_verification_id: ID_FILA },
  },
  moderate_resolve_report_atomic: {
    tachar: { p_notes: NOTA_DEL_EQUIPO },
    dejar: { p_report_id: ID_FILA, p_status: "resolved", p_hide_target: false },
  },
  // El rechazo repite la nota del equipo dentro del aviso.
  notify_user_as_staff: {
    tachar: { p_mensaje: `Tu verificación fue rechazada: ${NOTA_DEL_EQUIPO}.` },
    dejar: { p_user_id: ID_FILA, p_tipo: "trust_upgrade", p_titulo: "Verificación rechazada", p_data: { verification_id: ID_FILA } },
  },
  resolve_dispute_admin: { tachar: { p_nota: NOTA_DEL_EQUIPO }, dejar: { p_dispute_id: ID_FILA, p_decision: "resolved" } },
  // Texto libre que la persona escribe para otros. Quedan el nombre de la
  // comunidad (nombra a un grupo) y las rutas de las imagenes.
  publicar_en_comunidad: {
    tachar: { p_texto: TEXTO_LIBRE },
    dejar: { p_community_id: ID_FILA, p_imagenes: ["comunidades/sintetica/imagen-0000.webp"] },
  },
  publicar_resena_local: { tachar: { p_comentario: TEXTO_LIBRE }, dejar: { p_reviewed_id: ID_FILA, p_rating: 5 } },
  create_purchase_request_v2: {
    tachar: { request_title: "Busco plomero sintetico, llamar al 000 000 0000", request_description: TEXTO_LIBRE },
    dejar: {
      operation_id: ID_FILA,
      category_slugs: ["hogar"],
      request_budget: 300,
      request_image_url: "https://sintetico.supabase.invalid/storage/v1/object/public/solicitudes/imagen-0000.webp",
      expiry_hours: 24,
    },
  },
  fundar_comunidad_v2: {
    tachar: { p_descripcion: TEXTO_LIBRE },
    dejar: { p_nombre: "Comunidad Sintetica", p_categoria_id: ID_FILA, p_privada: true, p_creation_id: ID_FILA },
  },
  // El cursor del directorio es el nombre visible del ultimo comercio.
  comercios_de_comunidad: {
    tachar: { p_despues_nombre: "Persona Sintetica" },
    dejar: { p_community_id: ID_FILA, p_despues_id: ID_FILA, p_limite: 30 },
  },
  editar_descripcion_comunidad: { tachar: { p_descripcion: TEXTO_LIBRE }, dejar: { p_community_id: ID_FILA } },
  // El vendedor explica por que revierte un sello: puede nombrar al cliente.
  loyalty_revertir_evento: { tachar: { p_motivo: "Se equivoco Persona Sintetica" }, dejar: { p_event_id: ID_FILA } },
  // El vendedor escribe para sus clientes; en las condiciones cabe un WhatsApp o
  // una direccion. Cada vendedor tiene un solo programa vivo: el nombre no dice cual fallo.
  loyalty_programa_guardar: {
    tachar: { p_nombre: "Sellos Sinteticos", p_premio: "Premio sintetico", p_condiciones: TEXTO_LIBRE },
    dejar: { p_meta_sellos: 10, p_color: "#1F5A4E", p_plantilla: "clasica" },
  },
  // Pago al recibir: el reclamo y su respuesta son texto libre entre comprador y vendedor.
  abrir_reclamo_orden: {
    tachar: { p_descripcion: TEXTO_LIBRE },
    dejar: { p_orden_id: ID_FILA, p_motivo: "no_recibido", p_evidencia: [`${ID_FILA}/${ID_FILA}/${ID_FILA}.webp`] },
  },
  responder_reclamo_orden: { tachar: { p_respuesta: TEXTO_LIBRE }, dejar: { p_reclamo_id: ID_FILA } },
  // Panel /admin/pagos: la nota del admin puede nombrar a las partes.
  pagos_habilitar_vendedor_piloto: {
    tachar: { p_nota: TEXTO_LIBRE },
    dejar: { p_actor_id: ID_FILA, p_user_id: ID_FILA, p_habilitar: true },
  },
  pagos_desvincular_cuenta: { tachar: { p_nota: TEXTO_LIBRE }, dejar: { p_actor_id: ID_FILA, p_user_id: ID_FILA } },
  pagos_reactivar_cuenta: { tachar: { p_nota: TEXTO_LIBRE }, dejar: { p_actor_id: ID_FILA, p_user_id: ID_FILA } },
  resolver_reclamo_orden: {
    tachar: { p_nota: TEXTO_LIBRE },
    dejar: { p_actor_id: ID_FILA, p_reclamo_id: ID_FILA, p_resultado: "reembolso_parcial", p_monto_reembolso: 15050 },
  },
  pagos_resolver_captura_fallida: {
    tachar: { p_nota: TEXTO_LIBRE },
    dejar: { p_actor_id: ID_FILA, p_orden_id: ID_FILA, p_accion: "reintentar" },
  },
  pagos_resolver_disputa: {
    tachar: { p_nota: TEXTO_LIBRE },
    dejar: { p_actor_id: ID_FILA, p_orden_id: ID_FILA, p_resultado: "reembolso_parcial", p_monto_reembolso: 15050 },
  },
  pagos_atender_alerta: { tachar: { p_nota: TEXTO_LIBRE }, dejar: { p_actor_id: ID_FILA, p_alerta_id: ID_FILA } },
  pagos_pausar_todos: { tachar: { p_nota: TEXTO_LIBRE }, dejar: { p_actor_id: ID_FILA } },
  pagos_reanudar_todos: { tachar: { p_nota: TEXTO_LIBRE }, dejar: { p_actor_id: ID_FILA } },
  // Bandeja de WhatsApp: lo que escriben el cliente y el negocio, y los numeros.
  ingerir_webhook_whatsapp: {
    tachar: { p_cuerpo: `{"object":"whatsapp_business_account","entry":[{"changes":[{"value":{"messages":[{"from":"0000000000","text":{"body":"${TEXTO_LIBRE}"}}]}}]}]}` },
    dejar: { p_firma: `sha256=${"0".repeat(64)}` },
  },
  preparar_envio_whatsapp: { tachar: { p_texto: TEXTO_LIBRE }, dejar: { p_conversacion_id: ID_FILA } },
  cerrar_envio_whatsapp: {
    tachar: { p_wamid: "wamid.SINTETICO0000000000000000", p_error_detalle: "Detalle sintetico: el 000 000 0000 no recibe" },
    dejar: { p_mensaje_id: ID_FILA, p_error_codigo: 131030 },
  },
  conectar_canal_whatsapp: {
    tachar: { p_numero_mostrado: "+00 000 000 0000" },
    dejar: { p_negocio_id: ID_FILA, p_phone_number_id: "000000000000000", p_waba_id: "000000000000000" },
  },
  // Bandeja de Instagram y Messenger.
  ingerir_webhook_meta: {
    tachar: { p_cuerpo: `{"object":"instagram","entry":[{"messaging":[{"sender":{"id":"0000000000"},"message":{"text":"${TEXTO_LIBRE}"}}]}]}` },
    dejar: { p_firma: `sha256=${"0".repeat(64)}` },
  },
  preparar_envio_meta: { tachar: { p_texto: TEXTO_LIBRE }, dejar: { p_conversacion_id: ID_FILA } },
  cerrar_envio_meta: {
    tachar: { p_mid: "m_SINTETICO0000000000000000", p_error_detalle: "Detalle sintetico: la persona 0000000000 no recibe" },
    dejar: { p_mensaje_id: ID_FILA, p_error_codigo: 2534022 },
  },
  guardar_perfil_conversacion_meta: {
    tachar: { p_nombre: NOMBRE, p_usuario: USUARIO },
    dejar: { p_conversacion_id: ID_FILA },
  },
  conectar_canal_meta: {
    tachar: { p_nombre_mostrado: NEGOCIO },
    dejar: { p_negocio_id: ID_FILA, p_plataforma: "instagram", p_cuenta_id: "000000000000000", p_pagina_id: "000000000000000" },
  },
  // Conectar una red desde «Mis redes»: las huellas de los pases y la cuenta de Meta.
  empezar_conexion_de_red: {
    tachar: { p_estado_hash: HUELLA_DE_ESTADO, p_inicio_hash: HUELLA_DE_INICIO },
    dejar: { p_negocio_id: ID_FILA, p_red: "instagram", p_superficie: "web" },
  },
  abrir_conexion_de_red: {
    tachar: { p_estado_hash: HUELLA_DE_ESTADO, p_navegador_hash: HUELLA_DE_NAVEGADOR, p_inicio_hash: HUELLA_DE_INICIO },
    dejar: {},
  },
  recibir_vuelta_de_red: { tachar: { p_estado_hash: HUELLA_DE_ESTADO, p_navegador_hash: HUELLA_DE_NAVEGADOR }, dejar: {} },
  cancelar_conexion_de_red: { tachar: { p_navegador_hash: HUELLA_DE_NAVEGADOR }, dejar: {} },
  ver_conexion_de_red: { tachar: { p_comprobante_hash: HUELLA_DE_COMPROBANTE }, dejar: {} },
  guardar_llave_de_red: {
    tachar: {
      p_llave_id: "2f1c7a90-0000-4000-8000-000000000002",
      p_llave_cifrada: "v1.1.AAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBB.CCCC",
      p_opciones: [{ cuenta_id: "17840000000000000", nombre: "Panadería Ana", pagina_id: "17840000000000000" }],
      p_comprobante_hash: HUELLA_DE_COMPROBANTE,
      p_negocio_meta_id: "000000000000001",
    },
    dejar: { p_intento_id: ID_FILA, p_permisos: ["pages_messaging"], p_configuracion_id: "000000000000002", p_vence_at: null },
  },
  terminar_conexion_de_red: {
    tachar: { p_comprobante_hash: HUELLA_DE_COMPROBANTE, p_cuenta_id: "17840000000000000" },
    dejar: { p_negocio_id: ID_FILA },
  },
};

/** Los textos de un valor, a cualquier profundidad: lo que no puede aparecer en lo que se manda. */
function textosDe(valor: unknown): string[] {
  if (typeof valor === "string") return [valor];
  if (Array.isArray(valor)) return valor.flatMap(textosDe);
  if (valor !== null && typeof valor === "object") return Object.values(valor).flatMap(textosDe);
  return [];
}

test("redacta ai_analysis_raw y university_name de seller_verification", () => {
  assert.equal(sanitizeBodySupabase("seller_verification", "ai_analysis_raw", NOTA_IA), REDACTADO);
  assert.equal(sanitizeBodySupabase("seller_verification", "university_name", UNIVERSIDAD), REDACTADO);
});

test("deja pasar el resto de columnas, otras tablas y los valores nulos", () => {
  assert.equal(sanitizeBodySupabase("seller_verification", "status", "pending"), "pending");
  assert.equal(sanitizeBodySupabase("seller_verification", "document_type", "INE"), "INE");
  assert.equal(sanitizeBodySupabase("products_services", "university_name", UNIVERSIDAD), UNIVERSIDAD);
  assert.equal(sanitizeBodySupabase("seller_verification", "university_name", null), null);
  assert.equal(sanitizeBodySupabase("seller_verification", "ai_analysis_raw", undefined), undefined);
});

test("redacta el token de push de profiles y deja el null del cierre de sesion", () => {
  // usePushNotifications guarda en profiles.fcm_token el token de este telefono.
  assert.equal(sanitizeBodySupabase("profiles", "fcm_token", TOKEN_PUSH), REDACTADO);
  // signOut y el cambio de cuenta lo ponen en null: no lleva dato y sirve para diagnosticar.
  assert.equal(sanitizeBodySupabase("profiles", "fcm_token", null), null);
});

test("redacta coordenadas y el radio en cualquier tabla o RPC, con cualquier prefijo", () => {
  // Centro de Puebla (zona por defecto de la app): coordenada de ciudad, no de una persona.
  assert.equal(sanitizeBodySupabase("feed_nearby_requests_v2", "user_lat", 19.0414), REDACTADO);
  assert.equal(sanitizeBodySupabase("search_nearby_products_v4", "user_lng", -98.2063), REDACTADO);
  assert.equal(sanitizeBodySupabase("descubrir_comunidades", "p_lat", 19.0414), REDACTADO);
  assert.equal(
    sanitizeBodySupabase("products_services", "ubicacion_geo", "SRID=4326;POINT(-98.2063 19.0414)"),
    REDACTADO,
  );
  // Los que la lista cerrada de la primera version dejaba pasar.
  assert.equal(sanitizeBodySupabase("get_ranking_hiperlocal", "p_user_lat", 19.0414), REDACTADO);
  assert.equal(sanitizeBodySupabase("create_purchase_request_v2", "request_lng", -98.2063), REDACTADO);
  assert.equal(sanitizeBodySupabase("communities", "coverage_center", "SRID=4326;POINT(-98.2 19.0)"), REDACTADO);
  // El radio, junto al centro, describe la zona exacta que la persona miraba.
  assert.equal(sanitizeBodySupabase("feed_nearby_requests_v2", "radius_meters", 5000), REDACTADO);
  assert.equal(sanitizeBodySupabase("feed_nearby_requests_v2", "cat_slug", "comida"), "comida");
  // Una coordenada en texto bajo un nombre cualquiera tambien.
  assert.equal(sanitizeBodySupabase("products_services", "nota", "SRID=4326;POINT(-98.2063 19.0414)"), REDACTADO);
});

test("redacta coordenadas anidadas: el p_query de search_map_publications_v1", () => {
  // Lo que app/api/publications/map/route.ts manda: mapQuerySchema de packages/shared.
  const pQuery = {
    bounds: { west: -98.3063, south: 18.9414, east: -98.1063, north: 19.1414 },
    center: { lat: 19.0414, lng: -98.2063 },
    mode: "nearby",
    radius_meters: 5000,
    q: "tacos",
    categories: ["comida"],
  };
  const limpio = sanitizeBodySupabase("search_map_publications_v1", "p_query", Object.freeze(pQuery));
  assert.deepEqual(limpio, {
    bounds: REDACTADO,
    center: REDACTADO,
    mode: "nearby",
    radius_meters: REDACTADO,
    q: "tacos",
    categories: ["comida"],
  });
  assert.ok(!JSON.stringify(limpio).match(/19\.|98\./));
  // Lo demas de la consulta se queda igual que antes.
  assert.equal(pQuery.center.lat, 19.0414);
  const sinCoordenadas = { status: "active", ids: [1, 2] };
  assert.equal(sanitizeBodySupabase("products_services", "filtro", sinCoordenadas), sinCoordenadas);
});

test("una tabla nueva, como la futura del OCR, se agrega con una linea", () => {
  const sanitize = crearSanitizeBody({
    seller_verification: ["ai_analysis_raw"],
    lectura_ocr_sintetica: TODAS_LAS_COLUMNAS,
    otra_tabla_sintetica: ["curp"],
  });
  assert.equal(sanitize("lectura_ocr_sintetica", "curp_valida", true), REDACTADO);
  assert.equal(sanitize("lectura_ocr_sintetica", "cualquier_columna", CURP_SINTETICA), REDACTADO);
  assert.equal(sanitize("otra_tabla_sintetica", "curp", CURP_SINTETICA), REDACTADO);
  assert.equal(sanitize("otra_tabla_sintetica", "estado", "ok"), "ok");
  assert.equal(sanitize("seller_verification", "university_name", UNIVERSIDAD), UNIVERSIDAD);
});

test("un nombre de tabla raro no lee Object.prototype", () => {
  for (const tabla of ["constructor", "__proto__", "hasOwnProperty", "toString"]) {
    assert.equal(sanitizeBodySupabase(tabla, "university_name", UNIVERSIDAD), UNIVERSIDAD);
  }
});

type Captura = { span?: Record<string, unknown>; contexto?: Record<string, unknown> };

/**
 * La integracion real 0.3.0 con un Sentry de mentira: asi se ve exactamente que
 * le llega a startInactiveSpan (db.body) y a captureException (contexts.supabase)
 * cuando PostgREST responde con error. Sin red: el fetch es falso.
 */
test("la integracion real manda db.body y contexts.supabase.body ya redactados", async () => {
  const captura: Captura = {};
  const sentryFalso = {
    startInactiveSpan(opciones: { attributes?: Record<string, unknown> }) {
      captura.span = opciones.attributes;
      return { setAttribute() {}, setStatus() {}, end() {} };
    },
    captureException(_error: unknown, contexto?: { contexts?: Record<string, unknown> }) {
      captura.contexto = contexto?.contexts;
    },
    addBreadcrumb() {},
    SEMANTIC_ATTRIBUTE_SENTRY_OP: "sentry.op",
    SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN: "sentry.origin",
  };
  const integracion = supabaseIntegration(SupabaseClient, sentryFalso, {
    tracing: true,
    breadcrumbs: false,
    errors: true,
    sanitizeBody: sanitizeBodySupabase,
  }) as { setupOnce: () => void; _restore?: () => void };
  integracion.setupOnce();
  try {
    const peticiones: string[] = [];
    const fetchFalso: typeof fetch = async (entrada) => {
      peticiones.push(String(entrada));
      return new Response(
        JSON.stringify({ code: "23514", message: "sintetico", details: "sintetico", hint: null }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    };
    const cliente = createClient("https://sintetico.supabase.invalid", "llave-anonima-sintetica", {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: fetchFalso },
    });
    const { error } = await cliente
      .from("seller_verification")
      .update({ status: "pending", university_name: UNIVERSIDAD, ai_analysis_raw: NOTA_IA })
      .eq("id", ID_FILA);

    assert.equal(error?.code, "23514");
    assert.equal(peticiones.length, 1);
    const esperado = { status: "pending", university_name: REDACTADO, ai_analysis_raw: REDACTADO };
    assert.deepEqual(captura.span?.["db.body"], esperado);
    assert.deepEqual((captura.contexto?.supabase as { body?: unknown } | undefined)?.body, esperado);
    const todo = JSON.stringify(captura);
    for (const dato of [UNIVERSIDAD, "PERSONA SINTETICA"]) assert.ok(!todo.includes(dato), `quedo ${dato}`);

    // Los argumentos de una RPC llegan por el mismo camino (tabla = nombre de la funcion).
    await cliente.rpc("feed_nearby_requests_v2", { user_lat: 19.0414, user_lng: -98.2063, radius_meters: 5000 });
    assert.ok(peticiones.at(-1)?.endsWith("/rest/v1/rpc/feed_nearby_requests_v2"));
    const esperadoRpc = { user_lat: REDACTADO, user_lng: REDACTADO, radius_meters: REDACTADO };
    assert.deepEqual(captura.span?.["db.body"], esperadoRpc);
    assert.deepEqual((captura.contexto?.supabase as { body?: unknown } | undefined)?.body, esperadoRpc);

    // Y los anidados: la integracion solo llama a sanitizeBody con las claves de primer nivel.
    await cliente.rpc("search_map_publications_v1", {
      p_query: { center: { lat: 19.0414, lng: -98.2063 }, bounds: { west: -98.3, south: 18.9, east: -98.1, north: 19.1 }, q: "pan" },
    });
    const esperadoMapa = { p_query: { center: REDACTADO, bounds: REDACTADO, q: "pan" } };
    assert.deepEqual(captura.span?.["db.body"], esperadoMapa);
    assert.deepEqual((captura.contexto?.supabase as { body?: unknown } | undefined)?.body, esperadoMapa);
    const todoRpc = JSON.stringify(captura);
    for (const huella of ["19.04", "98.20", "18.9", "98.3"]) assert.ok(!todoRpc.includes(huella), `quedo ${huella}`);
  } finally {
    integracion._restore?.();
  }
});

/**
 * Las dos escrituras de fcm_token tal como las hace la app, por la integracion
 * real: la de usePushNotifications (con .select("id") detras) y la de signOut.
 * Las dos fallan para que tambien se vea contexts.supabase del error.
 */
test("la integracion real manda el token de push ya redactado y el null tal cual", async () => {
  const captura: Captura = {};
  const sentryFalso = {
    startInactiveSpan(opciones: { attributes?: Record<string, unknown> }) {
      captura.span = opciones.attributes;
      return { setAttribute() {}, setStatus() {}, end() {} };
    },
    captureException(_error: unknown, contexto?: { contexts?: Record<string, unknown> }) {
      captura.contexto = contexto?.contexts;
    },
    addBreadcrumb() {},
    SEMANTIC_ATTRIBUTE_SENTRY_OP: "sentry.op",
    SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN: "sentry.origin",
  };
  const integracion = supabaseIntegration(SupabaseClient, sentryFalso, {
    tracing: true,
    breadcrumbs: false,
    errors: true,
    sanitizeBody: sanitizeBodySupabase,
  }) as { setupOnce: () => void; _restore?: () => void };
  integracion.setupOnce();
  try {
    const fetchFalso: typeof fetch = async () =>
      new Response(
        JSON.stringify({ code: "42501", message: "sintetico", details: "sintetico", hint: null }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      );
    const cliente = createClient("https://sintetico.supabase.invalid", "llave-anonima-sintetica", {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: fetchFalso },
    });
    const cuerpoDelError = () => (captura.contexto?.supabase as { body?: unknown } | undefined)?.body;

    const { error } = await cliente
      .from("profiles")
      .update({ fcm_token: TOKEN_PUSH })
      .eq("id", ID_FILA)
      .select("id");
    assert.equal(error?.code, "42501");
    assert.deepEqual(captura.span?.["db.body"], { fcm_token: REDACTADO });
    assert.deepEqual(cuerpoDelError(), { fcm_token: REDACTADO });
    const todo = JSON.stringify(captura);
    for (const huella of [TOKEN_PUSH, "APA91b"]) assert.ok(!todo.includes(huella), `quedo ${huella}`);

    await cliente.from("profiles").update({ fcm_token: null }).eq("id", ID_FILA);
    assert.deepEqual(captura.span?.["db.body"], { fcm_token: null });
    assert.deepEqual(cuerpoDelError(), { fcm_token: null });
  } finally {
    integracion._restore?.();
  }
});

test("redacta el token de push y el dispositivo de apple_device_registrations y deja el pase", () => {
  assert.equal(sanitizeBodySupabase("apple_device_registrations", "push_token", TOKEN_APNS), REDACTADO);
  assert.equal(sanitizeBodySupabase("apple_device_registrations", "device_library_identifier", ID_DISPOSITIVO), REDACTADO);
  assert.equal(sanitizeBodySupabase("apple_device_registrations", "pass_id", ID_FILA), ID_FILA);
});

test("tacha los datos de persona de los argumentos de RPC y deja lo que sirve para diagnosticar", () => {
  for (const [rpc, { tachar, dejar }] of Object.entries(RPC_CON_DATOS_DE_PERSONA)) {
    for (const [argumento, valor] of Object.entries(tachar)) {
      assert.equal(sanitizeBodySupabase(rpc, argumento, valor), REDACTADO, `${rpc}.${argumento}`);
    }
    for (const [argumento, valor] of Object.entries(dejar)) {
      assert.deepEqual(sanitizeBodySupabase(rpc, argumento, valor), valor, `${rpc}.${argumento}`);
    }
  }
});

type Grabacion = { spans: (Record<string, unknown> | undefined)[]; contextos: (Record<string, unknown> | undefined)[] };

function crearClienteSintetico(fetchFalso: typeof fetch) {
  return createClient("https://sintetico.supabase.invalid", "llave-anonima-sintetica", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchFalso },
  });
}
type ClienteSintetico = ReturnType<typeof crearClienteSintetico>;

/**
 * La integracion real 0.3.0 con un Sentry de mentira y un PostgREST que siempre
 * responde con error: cada llamada deja su db.body (span) y su
 * contexts.supabase (error). Sin red.
 */
async function conIntegracionReal(prueba: (cliente: ClienteSintetico, grabacion: Grabacion) => Promise<void>) {
  const grabacion: Grabacion = { spans: [], contextos: [] };
  const sentryFalso = {
    startInactiveSpan(opciones: { attributes?: Record<string, unknown> }) {
      grabacion.spans.push(opciones.attributes);
      return { setAttribute() {}, setStatus() {}, end() {} };
    },
    captureException(_error: unknown, contexto?: { contexts?: Record<string, unknown> }) {
      grabacion.contextos.push(contexto?.contexts);
    },
    addBreadcrumb() {},
    SEMANTIC_ATTRIBUTE_SENTRY_OP: "sentry.op",
    SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN: "sentry.origin",
  };
  const integracion = supabaseIntegration(SupabaseClient, sentryFalso, {
    tracing: true,
    breadcrumbs: false,
    errors: true,
    sanitizeBody: sanitizeBodySupabase,
  }) as { setupOnce: () => void; _restore?: () => void };
  integracion.setupOnce();
  try {
    const fetchFalso: typeof fetch = async () =>
      new Response(JSON.stringify({ code: "P0001", message: "sintetico", details: "sintetico", hint: null }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    await prueba(crearClienteSintetico(fetchFalso), grabacion);
  } finally {
    integracion._restore?.();
  }
}

/** El db.body del span y el contexts.supabase.body del error de la ultima llamada. */
function cuerposDeLaUltima(grabacion: Grabacion) {
  return {
    span: grabacion.spans.at(-1)?.["db.body"],
    error: (grabacion.contextos.at(-1)?.supabase as { body?: unknown } | undefined)?.body,
  };
}

/** Las dos escrituras de la ruta de registro de Apple Wallet, tal como las hace con el cliente de servicio. */
test("la integracion real manda el registro de Apple Wallet sin el token ni el dispositivo", async () => {
  await conIntegracionReal(async (cliente, grabacion) => {
    await cliente
      .from("apple_device_registrations")
      .insert({ device_library_identifier: ID_DISPOSITIVO, pass_id: ID_FILA, push_token: TOKEN_APNS });
    assert.equal(grabacion.spans.length, 1);
    assert.equal(grabacion.contextos.length, 1);
    const alta = { device_library_identifier: REDACTADO, pass_id: ID_FILA, push_token: REDACTADO };
    assert.deepEqual(cuerposDeLaUltima(grabacion), { span: alta, error: alta });
    const todo = JSON.stringify(grabacion);
    for (const huella of [TOKEN_APNS, ID_DISPOSITIVO]) assert.ok(!todo.includes(huella), `quedo ${huella}`);

    await cliente
      .from("apple_device_registrations")
      .update({ push_token: TOKEN_APNS })
      .eq("device_library_identifier", ID_DISPOSITIVO)
      .eq("pass_id", ID_FILA);
    assert.equal(grabacion.contextos.length, 2);
    assert.deepEqual(cuerposDeLaUltima(grabacion), { span: { push_token: REDACTADO }, error: { push_token: REDACTADO } });
    // El dispositivo de los .eq() viaja en db.query, que no pasa por sanitizeBody.
    assert.ok(!JSON.stringify(grabacion).includes(TOKEN_APNS));
  });
});

test("la integracion real manda los argumentos de RPC sin datos de persona", async () => {
  await conIntegracionReal(async (cliente, grabacion) => {
    // rpc() no pasa por from(): la integracion parcha el PostgrestFilterBuilder,
    // que los dos comparten, la primera vez que alguien usa from(). En la app
    // eso pasa con la primera consulta.
    await cliente.from("profiles").select("id").eq("id", ID_FILA);
    for (const [rpc, { tachar, dejar }] of Object.entries(RPC_CON_DATOS_DE_PERSONA)) {
      const antes = grabacion.contextos.length;
      await cliente.rpc(rpc, { ...tachar, ...dejar });
      assert.equal(grabacion.contextos.length, antes + 1, `${rpc}: sin error capturado`);
      const esperado = { ...Object.fromEntries(Object.keys(tachar).map((argumento) => [argumento, REDACTADO])), ...dejar };
      assert.deepEqual(cuerposDeLaUltima(grabacion), { span: esperado, error: esperado }, rpc);
    }
    const todo = JSON.stringify(grabacion);
    for (const { tachar } of Object.values(RPC_CON_DATOS_DE_PERSONA)) {
      for (const huella of textosDe(tachar)) assert.ok(!todo.includes(huella), `quedo ${huella}`);
    }
  });
});

type Publico = Database["public"];
type NombresDe<N> = N extends keyof Publico["Functions"]
  ? keyof Publico["Functions"][N]["Args"]
  : N extends keyof Publico["Tables"]
    ? keyof Publico["Tables"][N]["Row"]
    : never;
type Reglas = typeof COLUMNAS_REDACTADAS;
type TablasQueNoExisten = Exclude<keyof Reglas, keyof Publico["Functions"] | keyof Publico["Tables"]>;
type NombresQueNoExisten = {
  [N in keyof Reglas]: Reglas[N] extends readonly (infer C)[] ? Exclude<C, NombresDe<N>> : never;
}[keyof Reglas];

test("cada tabla, RPC y nombre de COLUMNAS_REDACTADAS existe en los tipos de la base", () => {
  // Se comprueba al compilar (pnpm type-check y pnpm build). Una errata, o un
  // argumento que una migracion renombra, dejaria pasar el dato sin que ninguna
  // prueba lo note: el error de compilacion dice que nombre sobra.
  const sinErratas: [TablasQueNoExisten | NombresQueNoExisten] extends [never]
    ? true
    : TablasQueNoExisten | NombresQueNoExisten = true;
  assert.equal(sinErratas, true);
});

/**
 * La integracion captura TODO error de PostgREST con el cuerpo de la peticion,
 * y canjear responde P0002 cada vez que alguien abre un enlace caducado o
 * revocado: sin esta regla, el token de la invitacion viajaria en
 * contexts.supabase.body de cada uno de esos eventos.
 */
test("el token de una invitacion no sale en el cuerpo de canjear ni de la vista previa", () => {
  // Con la forma del token (64 hex), sintetico: no abre ninguna comunidad.
  const token = "ab12".repeat(16);
  assert.equal(sanitizeBodySupabase("canjear_invitacion_comunidad", "p_token", token), REDACTADO);
  assert.equal(sanitizeBodySupabase("vista_invitacion_comunidad", "p_token", token), REDACTADO);
  assert.equal(sanitizeBodySupabase("invitacion_pide_aprobacion", "p_token", token), REDACTADO);
  // Las otras RPC de comunidades siguen mandando su argumento, que sirve para diagnosticar.
  assert.equal(sanitizeBodySupabase("alternar_membresia_comunidad", "p_community_id", ID_FILA), ID_FILA);
});
