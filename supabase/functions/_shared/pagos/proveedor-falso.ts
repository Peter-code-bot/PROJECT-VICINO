// Proveedor de pagos en memoria, con el mismo contrato que el de Stripe y
// fallos programables. Lo usan las pruebas; arranque.ts solo lo elige con
// PAGOS_MODO=prueba y leerConfig rechaza falso + produccion. Modulo puro.
//
// Como Stripe, repite por clave de idempotencia: la misma clave devuelve el
// mismo resultado sin volver a aplicar el efecto. Un fallo `desconocido` (red,
// 5xx) no se guarda; `desconocido_tras_efecto` aplica el efecto, guarda el
// resultado bueno bajo la clave y aun asi responde `desconocido`, como un
// tiempo agotado despues de que el proveedor ya cobro.
import { parametrosDeMonto } from "./montos.ts";
import {
  type ContracargoNormalizado,
  type CuentaNormalizada,
  CuentaSinAcceso,
  ErrorPagos,
  type PagoNormalizado,
  type ProveedorPagos,
  type ResultadoOperacion,
} from "./tipos.ts";

export type RespuestaProgramada = "ok" | "rechazo" | "desconocido" | "desconocido_tras_efecto";
export type MetodoProgramable =
  | "capturar"
  | "anular"
  | "reembolsar"
  | "crearReserva"
  | "consultarPago"
  | "listarContracargos";

export interface ProveedorFalso extends ProveedorPagos {
  programar(metodo: MetodoProgramable, ...respuestas: RespuestaProgramada[]): void;
  readonly llamadas: ReadonlyArray<{ metodo: string; clave?: string; pagoId?: string }>;
  fijarPago(pagoId: string, pago: Partial<PagoNormalizado>): void;
  /** Extras de prueba, fuera del contrato de T-12. */
  fijarCuenta(cuentaId: string, cuenta: CuentaNormalizada): void;
  /** Con `pagoId` tambien sale en listarContracargos. */
  fijarContracargo(contracargoId: string, contracargo: ContracargoNormalizado, pagoId?: string): void;
  /** Sin acceso, sus pagos y disputas ya no se pueden leer. */
  fijarAcceso(cuentaId: string, conAcceso: boolean): void;
  pago(pagoId: string): PagoNormalizado | undefined;
}

/** La unica firma que acepta verificarWebhook del falso. */
export const FIRMA_FALSA_VALIDA = "firma-falsa-valida";

const PAGO_INICIAL: PagoNormalizado = Object.freeze({
  estado: "requiere_pago",
  capturable: 0,
  capturado: 0,
  reembolsado: 0,
  tresDS: null,
  captureBefore: null,
  porVencimiento: false,
}) as PagoNormalizado;

interface PagoGuardado {
  cuentaId: string | null;
  monto: number;
  pago: PagoNormalizado;
}

export function crearProveedorFalso(): ProveedorFalso {
  const llamadas: Array<{ metodo: string; clave?: string; pagoId?: string }> = [];
  const programadas = new Map<MetodoProgramable, RespuestaProgramada[]>();
  const porClave = new Map<string, unknown>();
  const pagos = new Map<string, PagoGuardado>();
  const cuentas = new Map<string, CuentaNormalizada>();
  const contracargos = new Map<string, { pagoId: string | null; contracargo: ContracargoNormalizado }>();
  const sinAcceso = new Set<string>();
  let siguiente = 1;

  const turno = (metodo: MetodoProgramable): RespuestaProgramada => programadas.get(metodo)?.shift() ?? "ok";
  const copia = (p: PagoNormalizado): PagoNormalizado => ({ ...p });
  const caido = () => new ErrorPagos("proveedor_no_disponible", 502);
  const memo = (metodo: string, clave: string) => porClave.get(`${metodo}:${clave}`);
  const guardar = (metodo: string, clave: string, valor: unknown) => porClave.set(`${metodo}:${clave}`, valor);

  /**
   * Las tres operaciones de dinero comparten forma: repetir por clave, aplicar
   * la respuesta programada y guardar el resultado definitivo.
   */
  function operar(
    metodo: "capturar" | "anular" | "reembolsar",
    i: { pagoId: string; cuentaId: string; clave: string },
    efecto: (g: PagoGuardado) => ResultadoOperacion,
  ): ResultadoOperacion {
    llamadas.push({ metodo, clave: i.clave, pagoId: i.pagoId });
    const previo = memo(metodo, i.clave) as ResultadoOperacion | undefined;
    if (previo) return previo.resultado === "ok" ? { resultado: "ok", pago: copia(previo.pago) } : { ...previo };
    const r = turno(metodo);
    if (r === "desconocido") return { resultado: "desconocido", codigo: "proveedor_no_disponible" };
    if (r === "rechazo") {
      const res: ResultadoOperacion = { resultado: "rechazo", codigo: "card_declined" };
      guardar(metodo, i.clave, res);
      return res;
    }
    const g = pagos.get(i.pagoId);
    const res: ResultadoOperacion = !g || (g.cuentaId !== null && g.cuentaId !== i.cuentaId)
      ? { resultado: "rechazo", codigo: "resource_missing" }
      : efecto(g);
    guardar(metodo, i.clave, res);
    if (r === "desconocido_tras_efecto") return { resultado: "desconocido", codigo: "proveedor_no_disponible" };
    return res.resultado === "ok" ? { resultado: "ok", pago: copia(res.pago) } : res;
  }

  const inesperado = (): ResultadoOperacion => ({ resultado: "rechazo", codigo: "payment_intent_unexpected_state" });

  return {
    id: "falso",
    llamadas,

    programar(metodo, ...respuestas) {
      const cola = programadas.get(metodo) ?? [];
      cola.push(...respuestas);
      programadas.set(metodo, cola);
    },

    fijarPago(pagoId, parcial) {
      const g = pagos.get(pagoId);
      if (g) g.pago = { ...g.pago, ...parcial };
      else pagos.set(pagoId, { cuentaId: null, monto: parcial.capturable ?? 0, pago: { ...PAGO_INICIAL, ...parcial } });
    },

    fijarCuenta(cuentaId, cuenta) {
      cuentas.set(cuentaId, { ...cuenta });
    },

    fijarContracargo(contracargoId, contracargo, pagoId) {
      const suPago = pagoId ?? contracargos.get(contracargoId)?.pagoId ?? null;
      contracargos.set(contracargoId, { pagoId: suPago, contracargo: { ...contracargo } });
    },

    fijarAcceso(cuentaId, conAcceso) {
      if (conAcceso) sinAcceso.delete(cuentaId);
      else sinAcceso.add(cuentaId);
    },

    pago(pagoId) {
      const g = pagos.get(pagoId);
      return g ? copia(g.pago) : undefined;
    },

    async crearCuentaVendedor({ userId, clave }) {
      llamadas.push({ metodo: "crearCuentaVendedor", clave });
      const previo = memo("crearCuentaVendedor", clave) as { cuentaId: string } | undefined;
      if (previo) return { ...previo };
      void userId; // El falso no guarda datos de la persona.
      const cuentaId = `acct_falso_${siguiente++}`;
      cuentas.set(cuentaId, { estado: "pendiente", puedeCobrar: false });
      guardar("crearCuentaVendedor", clave, { cuentaId });
      return { cuentaId };
    },

    async enlaceAlta({ cuentaId, volverA, reintentarEn }) {
      llamadas.push({ metodo: "enlaceAlta" });
      const u = new URL(`https://pagos-falso.invalid/alta/${encodeURIComponent(cuentaId)}`);
      u.searchParams.set("volver", volverA);
      u.searchParams.set("reintentar", reintentarEn);
      return { url: u.toString() };
    },

    async estadoCuenta(cuentaId) {
      llamadas.push({ metodo: "estadoCuenta" });
      const c = cuentas.get(cuentaId);
      if (!c) throw caido();
      return { ...c };
    },

    async crearReserva({ ordenId, cuentaId, monto, comision, clave }) {
      llamadas.push({ metodo: "crearReserva", clave });
      void ordenId;
      const params = parametrosDeMonto({ monto, comision });
      const previo = memo("crearReserva", clave) as { pagoId: string; clientSecret: string } | undefined;
      if (previo) return { ...previo };
      const r = turno("crearReserva");
      if (r === "desconocido") throw caido();
      if (r === "rechazo") throw new ErrorPagos("cobro_suspendido", 409);
      const pagoId = `pi_falso_${siguiente++}`;
      const res = { pagoId, clientSecret: `${pagoId}_secret_falso` };
      pagos.set(pagoId, { cuentaId, monto: params.amount, pago: { ...PAGO_INICIAL } });
      guardar("crearReserva", clave, res);
      if (r === "desconocido_tras_efecto") throw caido();
      return { ...res };
    },

    async capturar(i) {
      return operar("capturar", i, (g) => {
        if (g.pago.estado !== "requiere_captura" || i.monto > g.pago.capturable) return inesperado();
        g.pago = { ...g.pago, estado: "capturado", capturado: i.monto, capturable: 0 };
        return { resultado: "ok", pago: copia(g.pago) };
      });
    },

    async anular(i) {
      return operar("anular", i, (g) => {
        if (g.pago.estado === "capturado") return inesperado();
        g.pago = { ...g.pago, estado: "anulado", capturable: 0, porVencimiento: false };
        return { resultado: "ok", pago: copia(g.pago) };
      });
    },

    async reembolsar(i) {
      return operar("reembolsar", i, (g) => {
        if (g.pago.estado !== "capturado" || g.pago.reembolsado + i.monto > g.pago.capturado) {
          return { resultado: "rechazo", codigo: "charge_already_refunded" };
        }
        g.pago = { ...g.pago, reembolsado: g.pago.reembolsado + i.monto };
        return { resultado: "ok", pago: copia(g.pago) };
      });
    },

    async consultarPago({ pagoId, cuentaId }) {
      llamadas.push({ metodo: "consultarPago", pagoId });
      if (sinAcceso.has(cuentaId)) throw new CuentaSinAcceso();
      const r = turno("consultarPago");
      if (r === "desconocido" || r === "desconocido_tras_efecto") throw caido();
      if (r === "rechazo") throw caido();
      const g = pagos.get(pagoId);
      if (!g || (g.cuentaId !== null && g.cuentaId !== cuentaId)) throw caido();
      return copia(g.pago);
    },

    async consultarContracargo({ contracargoId }) {
      llamadas.push({ metodo: "consultarContracargo" });
      const c = contracargos.get(contracargoId);
      if (!c) throw caido();
      return { ...c.contracargo };
    },

    async listarContracargos({ pagoId, cuentaId }) {
      llamadas.push({ metodo: "listarContracargos", pagoId });
      if (sinAcceso.has(cuentaId)) throw new CuentaSinAcceso();
      if (turno("listarContracargos") !== "ok") throw caido();
      return [...contracargos.values()].filter((c) => c.pagoId === pagoId).map((c) => ({ ...c.contracargo }));
    },

    async verificarWebhook(cuerpo, firma) {
      llamadas.push({ metodo: "verificarWebhook" });
      if (firma !== FIRMA_FALSA_VALIDA) throw new ErrorPagos("firma_invalida", 400);
      try {
        return JSON.parse(cuerpo) as unknown;
      } catch {
        throw new ErrorPagos("firma_invalida", 400);
      }
    },
  };
}
