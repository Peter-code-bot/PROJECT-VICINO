/**
 * Lo que lee el admin en cada alerta de /admin/pagos: que paso, que hacer y los
 * datos utiles de su columna `detalle`.
 *
 * Los tipos salen de las migraciones y de las Edge Functions; alertas.test.ts
 * los lee de ahi, y uno nuevo sin texto la rompe.
 */

export interface TextoDeAlerta {
  titulo: string;
  paso: string;
  hacer: string;
}

export const TEXTOS_DE_ALERTA: Readonly<Record<string, TextoDeAlerta>> = {
  fuera_de_banda: {
    titulo: "Un pago se movió por fuera de VICINO",
    paso: "El procesador avisó de un cobro, una anulación o un reembolso que VICINO no pidió. La cuenta del vendedor quedó suspendida.",
    hacer:
      "Revisa el pago en el procesador. Si la orden está en «Reclamos abiertos» o en «Disputas sin reclamo», resuélvela ahí. Después decide si reactivas la cuenta en «Vendedores del piloto».",
  },
  captura_fallida: {
    titulo: "No se pudo cobrar una venta entregada",
    paso: "El comprador ya dio su código de entrega, pero el procesador rechazó el cobro.",
    hacer:
      "Busca la orden en «Cobros fallidos» y elige reintentar o cancelar. Si no está ahí, búscala en «Reclamos abiertos» o en «Disputas sin reclamo». Si ya dice «Cobrado» o «Cancelado», marca la alerta como atendida. No la cobres directo en el procesador: contaría como un movimiento por fuera.",
  },
  captura_atascada: {
    titulo: "Un cobro lleva más de 10 minutos sin confirmarse",
    paso: "El comprador ya dio su código, pero el procesador todavía no confirma el cobro. El sistema lo sigue intentando.",
    hacer: "Busca la orden en «Órdenes recientes». Si ya dice «Cobrado», marca la alerta como atendida. Si no, revisa el pago en el procesador.",
  },
  operacion_atascada: {
    titulo: "Un movimiento de dinero no se termina",
    paso: "VICINO lo intentó 10 veces o más y el procesador no da una respuesta clara. El sistema lo sigue intentando.",
    hacer: "Revisa el pago en el procesador y si su servicio está fallando. No hagas el movimiento a mano: contaría como hecho por fuera.",
  },
  anulacion_fallida: {
    titulo: "No se pudo liberar el monto apartado",
    paso: "La orden ya se cerró, pero el procesador no aceptó soltar el monto. Puede seguir apartado en la tarjeta del comprador.",
    hacer: "Revisa el pago en el procesador. Si sigue apartado, cancélalo ahí.",
  },
  reembolso_fallido: {
    titulo: "Un reembolso no salió",
    paso: "El procesador rechazó la devolución. El comprador todavía no tiene su dinero.",
    hacer:
      "Mira en el procesador por qué se rechazó. Después resuelve la orden otra vez en «Reclamos abiertos» o en «Disputas sin reclamo». Si se vuelve a rechazar, quien vende tiene que devolver el dinero de otra forma: cuando quien compró confirme que lo recibió, ciérrala con «Sin efecto». Si no está en ninguna de las dos, pide ayuda a quien lleva el sistema. No devuelvas el dinero directo en el procesador: contaría como un movimiento por fuera.",
  },
  autorizacion_vencida: {
    titulo: "El apartado venció antes de cobrar",
    paso: "El comprador ya dio su código, pero el banco soltó el monto antes del cobro. La orden se canceló y ya no se puede cobrar.",
    hacer: "Habla con las dos partes: el producto pudo entregarse sin pago. Tendrán que acordar otra forma de pagar.",
  },
  autorizacion_por_vencer: {
    titulo: "A un monto apartado le quedan pocas horas",
    paso: "Si no se cobra o se cancela pronto, el banco lo suelta y ya no se podrá cobrar.",
    hacer: "Busca la orden hoy mismo. Si está en «Reclamos abiertos», «Disputas sin reclamo» o «Cobros fallidos», resuélvela ahí.",
  },
  vendedor_suspendido: {
    titulo: "Se suspendió la cuenta de un vendedor",
    paso: "Se escribieron demasiados códigos de entrega incorrectos. El vendedor no puede recibir pagos con tarjeta.",
    hacer: "Habla con el vendedor. Si todo está en orden, busca su cuenta en «Vendedores del piloto» y reactívala.",
  },
  contracargo: {
    titulo: "Un comprador reclamó el cobro a su banco",
    paso: "El banco revisa el cobro y decide si le devuelve el dinero al comprador.",
    hacer: "Las pruebas de la entrega las manda el vendedor desde su panel de Stripe, no VICINO. Si el banco aún no decide, recuérdaselo antes de la fecha límite. La orden se actualiza sola cuando el banco decide.",
  },
  reclamo_abierto: {
    titulo: "Un comprador abrió un reclamo",
    paso: "El comprador dice que hubo un problema con su compra.",
    hacer: "Léelo en «Reclamos abiertos». Espera la respuesta del vendedor o a que se acabe su plazo, y decide.",
  },
  evento_atascado: {
    titulo: "Un aviso del procesador no se pudo leer",
    paso: "VICINO lo intentó muchas veces y lo dejó de intentar. Alguna orden puede tener un estado viejo, y puede haber más avisos así.",
    hacer: "Pide a quien lleva el sistema que lo revise, con el número del aviso.",
  },
  trabajador_sin_latido: {
    titulo: "El proceso automático de pagos no responde",
    paso: "Es el que cancela lo vencido y reintenta los cobros. Lleva más de 5 minutos sin dar señal.",
    hacer: "Avisa hoy mismo a quien lleva el sistema. Esta alerta no se cierra sola: márcala como atendida cuando el proceso vuelva.",
  },
  inconsistencia: {
    titulo: "VICINO y el procesador no coinciden",
    paso: "El estado del pago en el procesador no corresponde con el de la orden en VICINO.",
    hacer: "Compara los dos antes de mover dinero. Si no queda claro, pide ayuda a quien lleva el sistema.",
  },
  aviso_fallido: {
    titulo: "Faltó un aviso de un pago",
    paso: "El pago siguió su curso, pero uno de sus avisos no se pudo mandar. El sistema no lo vuelve a intentar.",
    hacer: "Busca la orden y avisa a las dos partes lo que pasó con su pago.",
  },
};

/** Mismo tipo, otro problema: la orden vencida que no se pudo cerrar. */
const VENCIMIENTO_FALLIDO: TextoDeAlerta = {
  titulo: "Una orden vencida no se pudo cerrar",
  paso: "Se acabó su plazo, pero el sistema no pudo cancelarla. El monto puede seguir apartado. El sistema lo sigue intentando.",
  hacer: "Busca la orden. Si ya dice «Cancelado» o «Vencido», marca la alerta como atendida. Si no, avisa a quien lleva el sistema.",
};

/** Y otro: la comparación de cada día no ha podido con algún pago (pagos_revisar_latido). */
const SIN_COMPARAR: TextoDeAlerta = {
  titulo: "Faltan pagos por comparar con el procesador",
  paso: "VICINO compara una vez al día, con el procesador, los pagos que todavía pueden cambiar, por si se perdió un aviso. Al menos uno lleva más de dos días sin compararse.",
  hacer:
    "Avisa a quien lleva el sistema. Mientras tanto, una devolución hecha por fuera o una disputa podrían no verse aquí. Márcala como atendida cuando lo revisen: si siguen faltando, sale otra al día siguiente.",
};

/** La misma, sin atrasos: la base le mantiene el número al día mientras siga abierta, y puede bajar a cero. */
const SIN_ATRASOS: TextoDeAlerta = {
  titulo: "Ya no hay pagos atrasados por comparar",
  paso: "Esta alerta salió porque al menos uno pasó más de dos días sin compararse con el procesador. Ya no queda ninguno así.",
  hacer: "Márcala como atendida, para que pueda salir otra si vuelve a pasar.",
};

/** Y otro: el procesador ya no deja leer los pagos de un vendedor. `cuenta_id` dice de quién, o `orden_id` si ya no tiene cuenta;
 * `ordenes`, cuántas compras. */
const CUENTA_SIN_ACCESO: TextoDeAlerta = {
  titulo: "La cuenta de un vendedor ya no da acceso",
  paso: "El procesador ya no deja ver sus pagos: pudo cerrar su cuenta o desconectarla de VICINO. Sus compras quedan sin comparar; si la cuenta vuelve, se comparan solas.",
  hacer:
    "Si esta alerta trae una cuenta, búscala en «Vendedores del piloto» y pregúntale al vendedor qué pasó. Si solo trae una orden, el vendedor ya no tiene cuenta en VICINO: esa orden es una de sus compras. Una devolución hecha por fuera o una disputa de esas compras no se vería aquí. Después márcala como atendida: solo sale otra si quedan más compras sin comparar, o si la cuenta vuelve a dar acceso y lo pierde de nuevo.",
};

/** La misma, cuando la cuenta ya contesta: la base le baja el número a cero mientras siga abierta. */
const CUENTA_CON_ACCESO: TextoDeAlerta = {
  titulo: "La cuenta de un vendedor ya volvió a dar acceso",
  paso: "Esta alerta salió porque el procesador no dejaba ver sus pagos. Ya los deja ver, y las compras que faltaban se comparan solas.",
  hacer: "Márcala como atendida.",
};

function comoObjeto(detalle: unknown): Record<string, unknown> {
  return detalle && typeof detalle === "object" && !Array.isArray(detalle) ? (detalle as Record<string, unknown>) : {};
}

export function textoDeAlerta(tipo: string, detalle?: unknown): TextoDeAlerta {
  const { motivo, ordenes } = comoObjeto(detalle);
  if (tipo === "inconsistencia" && motivo === "vencimiento_fallido") return VENCIMIENTO_FALLIDO;
  if (tipo === "inconsistencia" && motivo === "sin_comparar") return ordenes === "0" ? SIN_ATRASOS : SIN_COMPARAR;
  if (tipo === "inconsistencia" && motivo === "cuenta_sin_acceso") return ordenes === "0" ? CUENTA_CON_ACCESO : CUENTA_SIN_ACCESO;
  if (Object.hasOwn(TEXTOS_DE_ALERTA, tipo)) return TEXTOS_DE_ALERTA[tipo]!;
  return {
    titulo: `Alerta de pagos sin explicación: ${tipo}`,
    paso: "El sistema avisó de algo que esta página todavía no sabe explicar.",
    hacer: "Revisa la orden o la cuenta. Pide a quien lleva el sistema que te diga qué significa ese nombre.",
  };
}

/** Por qué una cuenta está detenida (`cuentas_vendedor.suspendida_motivo`), como se lee en «Vendedores del piloto». */
const MOTIVOS_DE_DETENCION: Readonly<Record<string, string>> = {
  codigos_fallidos: "demasiados códigos de entrega incorrectos",
  fuera_de_banda: "un pago se movió por fuera de VICINO",
  pausa_general: "pausa general",
  // Sigue escrito después de atender la alerta: dice qué pasó, no qué falta.
  pausa_con_alerta: "tenía una alerta abierta al terminar una pausa general",
};

/** Un motivo nuevo sale con su nombre técnico: mejor eso que esconder que está detenida. */
export function textoDeDetencion(motivo: string): string {
  return Object.hasOwn(MOTIVOS_DE_DETENCION, motivo) ? MOTIVOS_DE_DETENCION[motivo]! : motivo;
}

const MOVIMIENTOS: Record<string, string> = {
  reservar: "apartar el monto",
  capturar: "cobrar",
  anular: "liberar el monto",
  reembolsar: "devolver el dinero",
};

/** Lo unico de `detalle` que se ensena, con su nombre y sus valores en espanol. Una clave nueva no sale sola. */
const DATOS: ReadonlyArray<{ clave: string; nombre: string; valores?: Record<string, string> }> = [
  {
    clave: "evento",
    nombre: "Cómo se supo",
    valores: {
      reserva_autorizada: "por un aviso de monto apartado",
      reserva_fallida: "por un aviso de pago fallido",
      pago_capturado: "por un aviso de cobro",
      pago_anulado: "por un aviso de anulación",
      pago_sincronizado: "al revisar el pago en el procesador",
      reembolso_creado: "por un aviso de reembolso",
      reembolso_fallido: "el banco rechazó la devolución después de pedirla",
      reembolso_fuera_de_banda: "por un reembolso que VICINO no pidió",
      operacion_reservar: "al apartar el monto",
      operacion_capturar: "al cobrar",
      operacion_anular: "al liberar el monto",
      operacion_reembolsar: "al devolver el dinero",
    },
  },
  { clave: "tipo", nombre: "Movimiento", valores: MOVIMIENTOS },
  { clave: "operacion", nombre: "Movimiento", valores: MOVIMIENTOS },
  {
    clave: "estado_pago",
    nombre: "En el procesador, el pago estaba",
    valores: { requiere_pago: "sin pagar", requiere_captura: "apartado, sin cobrar", capturado: "cobrado", anulado: "anulado" },
  },
  {
    // La alerta no se vuelve a escribir cuando el banco decide: es lo que se sabia al salir.
    clave: "estado",
    nombre: "Cuando salió esta alerta",
    valores: {
      abierto: "el banco todavía no decidía",
      ganado: "el banco le dio la razón al vendedor",
      perdido: "el banco le dio la razón al comprador",
    },
  },
  {
    clave: "motivo",
    nombre: "Motivo",
    valores: {
      codigos_fallidos: "demasiados códigos de entrega incorrectos",
      vencimiento_fallido: "no se pudo cancelar al vencer",
      sin_comparar: "más de dos días sin compararse",
      cuenta_sin_acceso: "la cuenta ya no da acceso",
      otro_cobrado: "el monto cobrado es distinto",
      otro_devuelto: "el monto devuelto es distinto",
      sigue_apartado: "el monto sigue apartado aunque la orden ya se cerró",
      otra_disputa: "el resultado de una disputa es distinto",
    },
  },
  { clave: "ordenes", nombre: "Pagos sin comparar" },
  {
    clave: "aviso",
    nombre: "Aviso que faltó",
    valores: {
      pago_apartado: "el monto quedó apartado",
      pago_cobrado: "el pago se cobró",
      pago_cancelado: "el pago se canceló",
      pago_cancelado_comprador: "el comprador canceló",
      pago_cancelado_vendedor: "el vendedor canceló",
      pago_vencido: "se acabó el plazo de entrega",
      pago_reclamo: "se abrió un reclamo",
      pago_reclamo_respondido: "el vendedor respondió al reclamo",
      pago_en_revision: "el pago está en revisión",
      pago_resuelto: "se resolvió la revisión",
      pago_contracargo_abierto: "el comprador reclamó a su banco",
      pago_contracargo: "el banco decidió",
    },
  },
  { clave: "ultimo_at", nombre: "Última señal" },
  {
    // Estos tres los pone VICINO; los demas son del procesador y salen tal cual, para buscarlos ahi.
    clave: "codigo",
    nombre: "Motivo del rechazo",
    valores: {
      estado_no_permite: "el pago ya no admitía ese movimiento",
      sin_pago_externo: "la orden no tiene un pago en el procesador",
      rechazo_proveedor: "el procesador no dijo por qué",
    },
  },
  { clave: "sqlstate", nombre: "Código técnico" },
  { clave: "operacion_id", nombre: "Número del movimiento" },
  { clave: "evento_id", nombre: "Número del aviso" },
  { clave: "reclamo_id", nombre: "Número del reclamo" },
];

/** Un codigo o un numero de referencia. Un texto suelto no pasa: podria traer datos de alguien. */
const REFERENCIA = /^[\w.-]{1,80}$/;

function valorLegible(clave: string, valor: unknown, valores: Record<string, string> = {}): string | null {
  if (clave === "ultimo_at") {
    if (valor === null) return "nunca";
    const cuando = new Date(typeof valor === "string" ? valor : Number.NaN);
    if (Number.isNaN(cuando.getTime())) return null;
    return cuando.toLocaleString("es-MX", { dateStyle: "short", timeStyle: "short", timeZone: "America/Mexico_City" });
  }
  if (typeof valor !== "string" || !REFERENCIA.test(valor)) return null;
  return Object.hasOwn(valores, valor) ? valores[valor]! : valor;
}

export function datosDeAlerta(detalle: unknown): string[] {
  const datos = comoObjeto(detalle);
  return DATOS.flatMap(({ clave, nombre, valores }) => {
    if (!Object.hasOwn(datos, clave)) return [];
    const valor = valorLegible(clave, datos[clave], valores);
    return valor === null ? [] : [`${nombre}: ${valor}`];
  });
}
