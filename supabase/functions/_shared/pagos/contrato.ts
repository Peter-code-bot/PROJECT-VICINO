// Hints del contrato de Pago al recibir y su HTTP ("Hints, HTTP y mensajes" en
// tasks.md). Modulo puro. La prueba del contrato (T-30) los compara con los
// HINT de las migraciones 20261206*.

/** SQLSTATE propio -> HTTP. Cualquier otro SQLSTATE es error_interno (500). */
export const HTTP_DE_SQLSTATE: Readonly<Record<string, number>> = Object.freeze({
  "42501": 403,
  PT404: 404,
  PT409: 409,
  PT422: 422,
});

const HINTS_403 = [
  "no_autorizado",
  "cuenta_suspendida",
  "no_es_admin",
  "admin_es_parte",
  "canal_de_servidor",
  "bitacora_inmutable",
] as const;

const HINTS_404 = [
  "venta_no_disponible",
  "orden_no_disponible",
  "reclamo_no_disponible",
  "cuenta_no_disponible",
  "alerta_no_disponible",
  "operacion_no_disponible",
] as const;

const HINTS_409 = [
  "venta_no_pendiente",
  "venta_no_elegible",
  "vendedor_no_habilitado",
  "cobro_suspendido",
  "entrega_no_permitida",
  "categoria_no_permitida",
  "estado_no_permite",
  "orden_no_autorizada",
  "sin_codigo",
  "codigo_bloqueado",
  "codigo_congelado",
  "codigo_vencido",
  "limite_revelaciones",
  "cuenta_no_coincide",
  "reclamo_fuera_de_plazo",
  "reclamo_ya_abierto",
  "reclamo_ya_respondido",
  "respuesta_fuera_de_plazo",
  "reclamo_cerrado",
  "resultado_no_aplicable",
  "reclamo_abierto",
  "contracargo_abierto",
  "operacion_pendiente",
  "cuenta_ya_vinculada",
  "cuenta_en_uso",
  "cuenta_con_ordenes",
  "cuenta_con_ordenes_vivas",
  "venta_con_orden_viva",
  "usa_codigo_entrega",
  "usa_cancelar_orden",
  "tope_primeras_ventas",
  "tope_semanal_vendedor",
  "tope_ordenes_abiertas",
  "tope_semanal_comprador",
  "demasiados_intentos",
  "pausa_general",
  "modo_cobro_inmutable",
  "pago_ya_registrado",
] as const;

const HINTS_422 = [
  "monto_fuera_de_rango",
  "codigo_invalido",
  "motivo_invalido",
  "descripcion_invalida",
  "evidencia_invalida",
  "respuesta_invalida",
  "nota_requerida",
  "monto_invalido",
  "accion_invalida",
  "evento_invalido",
] as const;

/** Hints que solo nacen en las Edge Functions, con su HTTP. */
const HINTS_EDGE: Readonly<Record<string, number>> = Object.freeze({
  pagos_apagados: 503,
  proveedor_no_disponible: 502,
  solicitud_invalida: 400,
  sesion_invalida: 401,
  codigo_incorrecto: 409,
  error_interno: 500,
  firma_invalida: 400,
  modo_no_coincide: 400,
});

/**
 * Marcados (interno) en el contrato: nunca llegan a una persona. Si uno sale
 * de una funcion, respuestaDeError lo cambia por error_interno.
 */
export const HINTS_INTERNOS: readonly string[] = Object.freeze([
  "canal_de_servidor",
  "bitacora_inmutable",
  "operacion_no_disponible",
  "modo_cobro_inmutable",
  "pago_ya_registrado",
  "evento_invalido",
]);

function tabla(): Record<string, number> {
  const t: Record<string, number> = {};
  for (const h of HINTS_403) t[h] = 403;
  for (const h of HINTS_404) t[h] = 404;
  for (const h of HINTS_409) t[h] = 409;
  for (const h of HINTS_422) t[h] = 422;
  for (const [h, s] of Object.entries(HINTS_EDGE)) t[h] = s;
  return t;
}

/** Hint -> HTTP, para los del SQL y los de Edge. */
export const HTTP_DE_HINT: Readonly<Record<string, number>> = Object.freeze(tabla());

/** Todos los hints del contrato (SQL y Edge), sin repetir. */
export const HINTS_PAGOS: readonly string[] = Object.freeze(Object.keys(HTTP_DE_HINT));

/** Hints que salen del SQL (con SQLSTATE propio). */
export const HINTS_SQL: readonly string[] = Object.freeze([
  ...HINTS_403,
  ...HINTS_404,
  ...HINTS_409,
  ...HINTS_422,
]);

export function esHint(h: unknown): h is string {
  return typeof h === "string" && Object.prototype.hasOwnProperty.call(HTTP_DE_HINT, h);
}

const LLAVES_DE_IDS = new Set(["orden_id", "operacion_id", "evento_id", "cuenta_id", "alerta_id"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function esUuid(v: unknown): v is string {
  return typeof v === "string" && UUID.test(v);
}

/**
 * Lo unico que va a Sentry junto a una alerta: ids internos (uuid) con llaves
 * conocidas. Nada del proveedor, montos, codigos ni textos.
 */
export function soloIdsInternos(ids: Record<string, string>): Record<string, string> {
  const fuera: Record<string, string> = {};
  for (const [k, v] of Object.entries(ids)) {
    if (LLAVES_DE_IDS.has(k) && esUuid(v)) fuera[k] = v.toLowerCase();
  }
  return fuera;
}
