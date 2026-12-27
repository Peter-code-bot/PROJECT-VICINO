import { pagosHabilitado } from "./flag";

/**
 * El unico camino de un error de Pago al recibir hacia una persona.
 *
 * Las RPC y las Edge Functions responden con un hint de la lista cerrada del
 * contrato ("Hints, HTTP y mensajes" en
 * openspec/changes/2026-12-06-pago-al-recibir/tasks.md). Aqui cada hint tiene
 * su texto; los internos, que nunca deberian llegar a una persona, y cualquier
 * cosa desconocida (un texto de Postgres, un mensaje del proveedor) se
 * muestran con el generico. Nada de lo que llega se pinta tal cual.
 */

const GENERICO = "No se pudo completar. Intenta de nuevo.";

export const MENSAJES_PAGOS = {
  // 42501 -> 403
  no_autorizado: "Inicia sesión para continuar.",
  cuenta_suspendida: "Tu cuenta está suspendida.",
  no_es_admin: "Solo un admin puede hacer esto.",
  admin_es_parte: "No puedes resolver una venta en la que participas.",
  canal_de_servidor: GENERICO,
  bitacora_inmutable: GENERICO,
  // PT404 -> 404
  venta_no_disponible: "Esta venta ya no está disponible.",
  orden_no_disponible: "Este pago ya no está disponible.",
  reclamo_no_disponible: "Este reclamo ya no está disponible.",
  cuenta_no_disponible: "Esta cuenta de cobro no existe.",
  alerta_no_disponible: "La alerta ya no existe.",
  operacion_no_disponible: GENERICO,
  // PT409 -> 409
  venta_no_pendiente: "La venta ya no está pendiente.",
  venta_no_elegible: "Esta venta no puede usar Pago al recibir.",
  vendedor_no_habilitado: "Este vendedor aún no recibe Pago al recibir.",
  cobro_suspendido: "Los cobros con tarjeta de este vendedor están pausados.",
  entrega_no_permitida: "Pago al recibir solo funciona con entrega en persona.",
  categoria_no_permitida: "Esta categoría no acepta Pago al recibir.",
  estado_no_permite: "Esta acción ya no está disponible para este pago.",
  // El código solo se ofrece con el monto apartado: si ya no lo está, la tarjeta se quedó atrás.
  orden_no_autorizada: "Este pago ya cambió. Espera a que se actualice.",
  sin_codigo: "Pide al comprador que toque «Ya estoy con el vendedor».",
  codigo_bloqueado: "Demasiados intentos. Espera 15 minutos.",
  codigo_congelado: "El código se bloqueó. El comprador debe generar uno nuevo.",
  codigo_vencido: "El código venció. El comprador debe generar uno nuevo.",
  limite_revelaciones: "Ya no se pueden generar más códigos para este pago.",
  cuenta_no_coincide: "Este pago se hizo con otra cuenta de cobro.",
  reclamo_fuera_de_plazo: "El plazo para reclamar ya pasó.",
  reclamo_ya_abierto: "Ya hay un reclamo abierto.",
  reclamo_ya_respondido: "Ya respondiste este reclamo.",
  respuesta_fuera_de_plazo: "El plazo para responder ya pasó.",
  reclamo_cerrado: "El reclamo ya se resolvió.",
  reclamo_abierto: "Esta orden tiene un reclamo abierto: resuélvelo desde el reclamo.",
  contracargo_abierto: "Hay un contracargo abierto: lo cierra el procesador.",
  operacion_pendiente: "Hay un movimiento en curso con el procesador. Espera a que termine.",
  resultado_no_aplicable: "Esa resolución no aplica a este pago.",
  cuenta_ya_vinculada: "Tu cuenta de cobro ya está vinculada.",
  cuenta_en_uso: "Esa cuenta de cobro ya pertenece a otro vendedor.",
  cuenta_con_ordenes: "Tienes pagos con tarjeta recientes. Podrás borrar tu cuenta 120 días después del último.",
  cuenta_con_ordenes_vivas: "Hay pagos en curso con esta cuenta.",
  venta_con_orden_viva: "Hay un pago en curso con esta venta.",
  usa_codigo_entrega: "Esta venta se confirma con el código de entrega.",
  usa_cancelar_orden: "Cancela desde la tarjeta del pago.",
  tope_primeras_ventas: "En sus primeras 5 ventas este vendedor acepta hasta $500 con tarjeta.",
  tope_semanal_vendedor: "Este vendedor llegó a su límite semanal con tarjeta.",
  tope_ordenes_abiertas: "Ya tienes 2 pagos con tarjeta en curso.",
  tope_semanal_comprador: "Llegaste a tu límite semanal con tarjeta ($3,000).",
  demasiados_intentos: "Demasiados intentos de pago hoy. Intenta mañana.",
  // Solo lo ve administración, al habilitar o reactivar a alguien durante la pausa.
  pausa_general: "Los cobros están en pausa para todos. Primero vuelve a permitirlos en «Pausa general».",
  modo_cobro_inmutable: GENERICO,
  pago_ya_registrado: GENERICO,
  // PT422 -> 422
  monto_fuera_de_rango: "Pago al recibir acepta de $10 a $1,500.",
  codigo_invalido: "El código tiene 6 dígitos.",
  motivo_invalido: "Elige un motivo.",
  descripcion_invalida: "Describe el problema en 10 a 1000 caracteres.",
  evidencia_invalida: "Las fotos no son válidas (máximo 3).",
  respuesta_invalida: "Escribe tu respuesta en 10 a 1000 caracteres.",
  nota_requerida: "Escribe una nota de 10 a 1000 caracteres.",
  monto_invalido: "El monto no es válido.",
  accion_invalida: "Acción no válida.",
  evento_invalido: GENERICO,
  // Solo Edge
  pagos_apagados: "Pago al recibir no está disponible por ahora.",
  proveedor_no_disponible: "El procesador de pagos no responde. Intenta en un momento.",
  solicitud_invalida: "Solicitud no válida.",
  sesion_invalida: "Tu sesión venció. Inicia sesión de nuevo.",
  codigo_incorrecto: "Código incorrecto.",
  error_interno: GENERICO,
  firma_invalida: GENERICO,
  modo_no_coincide: GENERICO,
} as const satisfies Record<string, string>;

export type HintPagos = keyof typeof MENSAJES_PAGOS;

/** Los hints que nunca deberian llegar a una persona: se muestran con el generico. */
export const HINTS_INTERNOS: ReadonlySet<HintPagos> = new Set<HintPagos>([
  "canal_de_servidor",
  "bitacora_inmutable",
  "operacion_no_disponible",
  "modo_cobro_inmutable",
  "pago_ya_registrado",
  "evento_invalido",
  "error_interno",
  "firma_invalida",
  "modo_no_coincide",
]);

const HINTS: ReadonlySet<string> = new Set(Object.keys(MENSAJES_PAGOS));

export function esHintPagos(valor: unknown): valor is HintPagos {
  // Object.keys y no `in`: "constructor" o "toString" no son hints.
  return typeof valor === "string" && HINTS.has(valor);
}

/** Un hint conocido tal cual; cualquier otra cosa, error_interno. */
export function normalizarHint(valor: unknown): HintPagos {
  return esHintPagos(valor) ? valor : "error_interno";
}

/**
 * Se pidio un cambio y la respuesta no llego a tiempo: pudo hacerse, asi que el
 * texto no dice que fallo. Lo decide la web, no el servidor: por eso no es un
 * hint del contrato, y los dos de abajo tampoco.
 */
export const SIN_RESPUESTA = "sin_respuesta";

/** La llamada se corto y solo traia algo para la pantalla: basta con volver a pedirlo. */
export const SIN_CONEXION = "sin_conexion";

/**
 * Se corto un cambio. Que no saliera y que se perdiera la respuesta se ven igual
 * desde aqui: como con SIN_RESPUESTA, pudo hacerse.
 */
export const SIN_CONEXION_EN_DUDA = "sin_conexion_en_duda";

/** Si el cambio pudo hacerse sin que nos enteraramos: toca volver a leer, y no deshacer nada. */
export function pudoHacerse(error: string): boolean {
  return error === SIN_RESPUESTA || error === SIN_CONEXION_EN_DUDA;
}

export function mensajePagos(hint: string | undefined): string {
  switch (hint) {
    case SIN_RESPUESTA:
      return "No sabemos si se completó. Si en un momento no ves el cambio, inténtalo de nuevo.";
    case SIN_CONEXION:
      return "Se cortó la conexión. Revisa tu internet e inténtalo de nuevo.";
    case SIN_CONEXION_EN_DUDA:
      return "Se cortó la conexión y no sabemos si se completó. Revisa tu internet y, si no ves el cambio, inténtalo de nuevo.";
    default:
      return MENSAJES_PAGOS[normalizarHint(hint)];
  }
}

/**
 * `cobro_suspendido` visto por quien vende, que solo lo encuentra al teclear un codigo: el monto ya esta apartado, no se
 * cobra mientras su cuenta siga detenida, y al vencer el plazo se suelta como siempre (20261231000400).
 */
const SUS_COBROS_EN_PAUSA =
  "Tus cobros con tarjeta están pausados. El monto sigue apartado, pero no se cobra mientras sigan así. Si el plazo vence antes, el banco lo libera.";
/**
 * Puede ser que Stripe le pida datos, y eso lo arregla ella en esa pantalla. No existe con los pagos apagados, y a quien
 * ya no esta en el piloto no le sale.
 */
const DONDE_DICE_QUE_HACER = " Si en Configuración te sale «Cobros con tarjeta», ahí dice qué hacer.";
const TODOS_EN_PAUSA =
  "Los cobros con tarjeta están en pausa en todo VICINO. El monto sigue apartado, pero no se cobra mientras dure la pausa. Si el plazo vence antes, el banco lo libera.";

/** Lo mismo que mensajePagos, para quien vende: de sus cobros pausados no se le habla como de los de otra persona. */
export function mensajeParaQuienVende(hint: string | undefined, datos?: Record<string, unknown>): string {
  if (hint !== "cobro_suspendido") return mensajePagos(hint);
  if (datos?.pausaGeneral === true) return TODOS_EN_PAUSA;
  return pagosHabilitado() ? SUS_COBROS_EN_PAUSA + DONDE_DICE_QUE_HACER : SUS_COBROS_EN_PAUSA;
}

/**
 * El hint de un error de PostgREST (las RPC del contrato lo ponen en HINT).
 * Sin hint conocido -> error_interno: el texto de Postgres no sale de aqui.
 */
export function hintDeErrorRpc(error: unknown): HintPagos {
  if (error === null || typeof error !== "object") return "error_interno";
  return normalizarHint((error as { hint?: unknown }).hint);
}
