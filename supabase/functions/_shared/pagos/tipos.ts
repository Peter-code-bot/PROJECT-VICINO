// Tipos del carril Edge de Pago al recibir (contrato de
// openspec/changes/2026-12-06-pago-al-recibir/tasks.md, "Tipos de TypeScript del
// carril Edge"). Modulo puro: sin Deno ni npm:, corre igual en Deno y en tsx.

export type EstadoOrden =
  | "pendiente_pago"
  | "autorizada"
  | "captura_pendiente"
  | "captura_fallida"
  | "cobrada"
  | "en_disputa"
  | "cancelada"
  | "expirada"
  | "reembolsada";

export type EstadoCuenta = "pendiente" | "activa" | "restringida" | "suspendida" | "desconectada";

export type TipoOperacion = "reservar" | "capturar" | "anular" | "reembolsar";

export type TipoEvento =
  | "reserva.autorizada"
  | "reserva.fallida"
  | "pago.capturado"
  | "pago.anulado"
  | "reembolso.creado"
  | "reembolso.fallido"
  | "pago.sincronizado"
  | "contracargo.abierto"
  | "contracargo.cerrado"
  | "cuenta.actualizada";

export type IdProveedor = "stripe" | "falso";

export interface PagoNormalizado {
  estado: "requiere_pago" | "requiere_captura" | "capturado" | "anulado";
  capturable: number;
  capturado: number;
  reembolsado: number;
  tresDS: string | null;
  captureBefore: string | null;
  porVencimiento: boolean;
}

export interface ContracargoNormalizado {
  id: string;
  monto: number;
  motivo: string;
  estado: "abierto" | "ganado" | "perdido";
  fechaLimite: string | null;
}

export interface CuentaNormalizada {
  estado: "pendiente" | "activa" | "restringida";
  puedeCobrar: boolean;
}

export interface ResumenEvento {
  eventoExternoId: string;
  tipo: TipoEvento;
  cuentaExternaId: string;
  objetoId: string;
  contracargoId: string | null;
  livemode: boolean;
}

export interface EventoPendiente {
  id: string;
  proveedor: IdProveedor;
  tipo: TipoEvento;
  cuenta_externa_id: string;
  objeto_id: string;
  contracargo_id: string | null;
}

export interface EventoNormalizado {
  /** La fila del buzon (pagos_eventos): la base la aplica una sola vez. Sin ella es una relectura. */
  eventoId?: string;
  tipo: TipoEvento;
  proveedor: IdProveedor;
  cuentaExternaId: string;
  pagoExternoId: string | null;
  pago: PagoNormalizado | null;
  contracargo: ContracargoNormalizado | null;
  cuenta: CuentaNormalizada | null;
}

export type ResultadoOperacion =
  | { resultado: "ok"; pago: PagoNormalizado }
  | { resultado: "rechazo" | "desconocido"; codigo: string };

export interface DatosOperacion {
  operacion_id: string;
  tipo: TipoOperacion;
  estado: "pendiente" | "ok" | "fallo";
  /** De un `reembolsar`, a lo mas lo que falta por devolver; con todo ya devuelto, el monto con que se creo. */
  monto: number;
  intentos: number;
  creada_at: string;
  orden_id: string;
  proveedor: IdProveedor;
  cuenta_externa_id: string;
  pago_externo_id: string | null;
  monto_capturado: number;
  /** Sin lo perdido en contracargos: se compara con `PagoNormalizado.reembolsado`. */
  monto_reembolsado: number;
}

export interface ProveedorPagos {
  id: IdProveedor;
  crearCuentaVendedor(i: { userId: string; clave: string }): Promise<{ cuentaId: string }>;
  enlaceAlta(i: { cuentaId: string; volverA: string; reintentarEn: string }): Promise<{ url: string }>;
  estadoCuenta(cuentaId: string): Promise<CuentaNormalizada>;
  /** Lanza ErrorPagos proveedor_no_disponible | cobro_suspendido. */
  crearReserva(i: { ordenId: string; cuentaId: string; monto: number; comision: number; clave: string }): Promise<{
    pagoId: string;
    clientSecret: string;
  }>;
  capturar(i: { pagoId: string; cuentaId: string; monto: number; clave: string }): Promise<ResultadoOperacion>;
  anular(i: { pagoId: string; cuentaId: string; clave: string }): Promise<ResultadoOperacion>;
  reembolsar(i: { pagoId: string; cuentaId: string; monto: number; clave: string }): Promise<ResultadoOperacion>;
  consultarPago(i: { pagoId: string; cuentaId: string }): Promise<PagoNormalizado>;
  consultarContracargo(i: { contracargoId: string; cuentaId: string }): Promise<ContracargoNormalizado>;
  /** Todos los de un pago, del mas viejo al mas nuevo. Lanza si no se pueden leer completos. */
  listarContracargos(i: { pagoId: string; cuentaId: string }): Promise<ContracargoNormalizado[]>;
  /** Devuelve el evento crudo verificado; lanza ErrorPagos firma_invalida. */
  verificarWebhook(cuerpo: string, firma: string | null): Promise<unknown>;
}

/** Lanza ErrorPagos (ver rpc.ts). */
export interface ClienteRpc {
  llamar<T>(funcion: string, args?: Record<string, unknown>): Promise<T>;
}

export class ErrorPagos extends Error {
  constructor(
    readonly codigo: string,
    readonly http: number,
    readonly datos?: Record<string, unknown>,
  ) {
    super(codigo);
    this.name = "ErrorPagos";
  }
}

/**
 * El proveedor ya no deja leer la cuenta de quien vende: la cerro o quito el permiso. Hacia fuera es el mismo error de
 * siempre; solo la comparacion de cada dia lo distingue. Tambien lo da una llave de otra plataforma, asi que por si solo
 * no prueba nada: eso lo decide la base (pagos_anotar_sin_acceso).
 */
export class CuentaSinAcceso extends ErrorPagos {
  constructor() {
    super("proveedor_no_disponible", 502);
    this.name = "CuentaSinAcceso";
  }
}

export interface ConfigPagos {
  habilitado: boolean;
  proveedor: IdProveedor;
  modo: "prueba" | "produccion";
  sitioUrl: string;
  stripeSecreta: string | null;
  stripeWebhook: string | null;
  stripePublicable: string | null;
  trabajadorSecreto: string | null;
  sentryDsn: string | null;
}

export type Avisar = (alerta: string, ids: Record<string, string>) => void;

export interface UsuarioPeticion {
  id: string;
  /** Cliente con el JWT de quien llama: auth.uid() es esa persona. */
  rpc: ClienteRpc;
}

/**
 * Lo que arranque.ts arma para cada funcion (`ReturnType<typeof depsBase>`).
 * Vive aqui, en un modulo puro, para que los manejadores y sus pruebas no
 * importen nada de Deno.
 */
export interface DepsBase {
  config: ConfigPagos;
  /** Cliente con la llave de servicio: solo para RPC de servicio. */
  servicio: ClienteRpc;
  /** Si a quien vende la detuvo la pausa general, y no algo de su cuenta. */
  enPausaGeneral: (vendedorId: string) => Promise<boolean>;
  proveedor: ProveedorPagos;
  usuario: (req: Request) => Promise<UsuarioPeticion | null>;
  avisar: Avisar;
  esperarAlFondo: (p: Promise<unknown>) => void;
}
