import { z } from "zod";

/**
 * Tipos de la web para Pago al recibir. Salen del "Contrato compartido" de
 * openspec/changes/2026-12-06-pago-al-recibir/tasks.md: estados de la orden,
 * columnas que un comprador o vendedor puede leer y respuestas de las Edge
 * Functions. Las filas se validan con zod al leerlas: si la base cambia sin que
 * cambie este archivo, la pantalla no pinta datos a medias.
 */

export const ESTADOS_ORDEN = [
  "pendiente_pago",
  "autorizada",
  "captura_pendiente",
  "captura_fallida",
  "cobrada",
  "en_disputa",
  "cancelada",
  "expirada",
  "reembolsada",
] as const;
export const estadoOrdenSchema = z.enum(ESTADOS_ORDEN);
export type EstadoOrden = z.infer<typeof estadoOrdenSchema>;

export const ESTADOS_CUENTA = ["pendiente", "activa", "restringida", "suspendida", "desconectada"] as const;
export const estadoCuentaSchema = z.enum(ESTADOS_CUENTA);
export type EstadoCuenta = z.infer<typeof estadoCuentaSchema>;

export const MOTIVOS_RECLAMO = ["no_recibido", "no_coincide", "danado", "otro"] as const;
export type MotivoReclamo = (typeof MOTIVOS_RECLAMO)[number];

export const MOTIVOS_CANCELACION = ["cambio_de_planes", "no_se_presento", "otro"] as const;
export type MotivoCancelacion = (typeof MOTIVOS_CANCELACION)[number];

const fecha = z.string().min(1);

/**
 * Columnas de ordenes_pago que la vista de la orden lee. El comprador y el
 * vendedor tienen SELECT sobre mas columnas (todas menos proveedor,
 * cuenta_externa_id, pago_externo_id y capture_before), pero la pantalla solo
 * necesita estas. Pedir una columna sin GRANT tumba la consulta entera con 42501.
 */
export const COLUMNAS_ORDEN_VISTA =
  "id, sale_confirmation_id, buyer_id, seller_id, estado, clase_plazo, monto_autorizado, monto_capturado, " +
  "monto_reembolsado, pagar_antes_de, autorizada_at, entregar_antes_de, cobrada_at, reclamo_hasta, creada_at, actualizada_at";

export const ordenPagoVistaSchema = z.object({
  id: z.string().uuid(),
  // Nulas tras la baja de una de las partes (B18): la orden queda anonima.
  sale_confirmation_id: z.string().uuid().nullable(),
  buyer_id: z.string().uuid().nullable(),
  seller_id: z.string().uuid().nullable(),
  estado: estadoOrdenSchema,
  clase_plazo: z.enum(["general", "comida"]),
  monto_autorizado: z.number().int().nonnegative(),
  monto_capturado: z.number().int().nonnegative(),
  monto_reembolsado: z.number().int().nonnegative(),
  pagar_antes_de: fecha.nullable(),
  autorizada_at: fecha.nullable(),
  entregar_antes_de: fecha.nullable(),
  cobrada_at: fecha.nullable(),
  reclamo_hasta: fecha.nullable(),
  creada_at: fecha,
  actualizada_at: fecha,
});
export type OrdenPagoVista = z.infer<typeof ordenPagoVistaSchema>;

/** Columnas de ordenes_reclamos que ven las partes: todas menos codigo_en_chat, resuelto_por y nota_admin. */
export const COLUMNAS_RECLAMO_VISTA =
  "id, orden_id, motivo, descripcion, evidencia, respuesta, respondido_at, responder_hasta, estado, resultado, " +
  "monto_reembolso, abierto_at, resuelto_at";

export const reclamoVistaSchema = z.object({
  id: z.string().uuid(),
  orden_id: z.string().uuid(),
  motivo: z.enum(MOTIVOS_RECLAMO),
  // Nula si la baja de una parte borro el texto (B18).
  descripcion: z.string().nullable(),
  evidencia: z.array(z.string()).nullable(),
  respuesta: z.string().nullable(),
  respondido_at: fecha.nullable(),
  responder_hasta: fecha.nullable(),
  estado: z.enum(["abierto", "resuelto"]),
  resultado: z.string().nullable(),
  monto_reembolso: z.number().int().nullable(),
  abierto_at: fecha,
  resuelto_at: fecha.nullable(),
});
export type ReclamoVista = z.infer<typeof reclamoVistaSchema>;

/** Respuestas (`datos`) de las Edge Functions, tabla del contrato. */
export const datosCrearOrdenSchema = z.object({ ordenId: z.string().uuid(), estado: estadoOrdenSchema, repetida: z.boolean() });
export type DatosCrearOrden = z.infer<typeof datosCrearOrdenSchema>;

export const datosPrepararPagoSchema = z.object({
  clientSecret: z.string().min(1),
  llavePublicable: z.string().min(1),
  cuentaConectada: z.string().min(1),
  monto: z.number().int().positive(),
});
export type DatosPrepararPago = z.infer<typeof datosPrepararPagoSchema>;

export const datosEstadoOrdenSchema = z.object({ estado: estadoOrdenSchema });
export type DatosEstadoOrden = z.infer<typeof datosEstadoOrdenSchema>;

export const datosIniciarAltaSchema = z.object({ url: z.string().min(1) });
export type DatosIniciarAlta = z.infer<typeof datosIniciarAltaSchema>;

export const datosEstadoAltaSchema = z.object({
  // Nulo mientras el vendedor habilitado aun no tiene cuenta del proveedor (B5).
  estado: estadoCuentaSchema.nullable(),
  puedeCobrar: z.boolean(),
  habilitado: z.boolean(),
  // Solo si la detuvo la pausa de todos: de cualquier otro motivo no se dice nada.
  pausaGeneral: z.boolean().optional(),
});
export type DatosEstadoAlta = z.infer<typeof datosEstadoAltaSchema>;

/** revelar_codigo_entrega. El codigo vive solo en el estado del componente: nunca se guarda ni se registra. */
export const codigoReveladoSchema = z.object({
  codigo: z.string().regex(/^\d{6}$/),
  vence_at: fecha,
  revelaciones_restantes: z.number().int().nonnegative(),
});
export type CodigoRevelado = z.infer<typeof codigoReveladoSchema>;
