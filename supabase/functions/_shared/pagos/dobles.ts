// Dobles para las pruebas de los manejadores (handler.test.ts), que corren con
// tsx y con `deno test`. Modulo puro: nada de aqui se usa al servir.
import { crearProveedorFalso, type ProveedorFalso } from "./proveedor-falso.ts";
import { crearRpcFalso, type RespuestaRpcFalsa } from "./rpc.ts";
import type { ConfigPagos, DatosOperacion, DepsBase, EstadoOrden } from "./tipos.ts";

export const UUID_COMPRADOR = "00000000-0000-4000-8000-00000000000a";
export const UUID_VENDEDOR = "00000000-0000-4000-8000-00000000000b";
export const UUID_TERCERO = "00000000-0000-4000-8000-00000000000c";
export const UUID_ORDEN = "40000000-0000-4000-8000-000000000001";
export const UUID_VENTA = "60000000-0000-4000-8000-000000000001";
export const UUID_OPERACION = "30000000-0000-4000-8000-000000000001";
export const UUID_CUENTA_FILA = "70000000-0000-4000-8000-000000000001";

export function configDePrueba(c: Partial<ConfigPagos> = {}): ConfigPagos {
  return {
    habilitado: true,
    proveedor: "falso",
    modo: "prueba",
    sitioUrl: "https://vicino.test",
    stripeSecreta: null,
    stripeWebhook: null,
    stripePublicable: "pk_test_FALSO",
    trabajadorSecreto: null,
    sentryDsn: null,
    ...c,
  };
}

export type RpcFalso = ReturnType<typeof crearRpcFalso>;

export interface DepsDePrueba extends DepsBase {
  servicio: RpcFalso;
  proveedor: ProveedorFalso;
  /** RPC con el JWT de cada usuario, por id. */
  rpcDeUsuario: Map<string, RpcFalso>;
  avisos: Array<[string, Record<string, string>]>;
  alFondo: Promise<unknown>[];
}

/**
 * Deps con proveedor falso y RPC falsos. La sesion sale de la cabecera
 * `Authorization: Bearer <id de usuario>` (en Deno la valida Supabase).
 */
export function depsDePrueba(o: {
  config?: Partial<ConfigPagos>;
  servicio?: Record<string, RespuestaRpcFalsa>;
  usuarios?: Record<string, Record<string, RespuestaRpcFalsa>>;
  enPausaGeneral?: (vendedorId: string) => Promise<boolean>;
  proveedor?: ProveedorFalso;
} = {}): DepsDePrueba {
  const rpcDeUsuario = new Map<string, RpcFalso>();
  for (const [id, respuestas] of Object.entries(o.usuarios ?? {})) rpcDeUsuario.set(id, crearRpcFalso(respuestas));
  const avisos: Array<[string, Record<string, string>]> = [];
  const alFondo: Promise<unknown>[] = [];
  return {
    config: configDePrueba(o.config),
    servicio: crearRpcFalso(o.servicio ?? {}),
    enPausaGeneral: o.enPausaGeneral ?? (async () => false),
    proveedor: o.proveedor ?? crearProveedorFalso(),
    rpcDeUsuario,
    avisos,
    alFondo,
    usuario: async (req) => {
      const m = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "");
      const id = m?.[1];
      const rpc = id ? rpcDeUsuario.get(id) : undefined;
      return id && rpc ? { id, rpc } : null;
    },
    avisar: (alerta, ids) => {
      avisos.push([alerta, ids]);
    },
    esperarAlFondo: (p) => {
      alFondo.push(p);
    },
  };
}

export function peticion(cuerpo: unknown, o: { usuario?: string; cabeceras?: Record<string, string>; crudo?: string } = {}): Request {
  const cabeceras: Record<string, string> = { "content-type": "application/json", ...(o.cabeceras ?? {}) };
  if (o.usuario) cabeceras.authorization = `Bearer ${o.usuario}`;
  return new Request("https://funciones.test/v1/pagos", {
    method: "POST",
    headers: cabeceras,
    body: o.crudo ?? JSON.stringify(cuerpo),
  });
}

export async function leer(r: Response): Promise<{ status: number; cuerpo: { ok: boolean; error?: string; datos?: any } }> {
  return { status: r.status, cuerpo: await r.json() };
}

/** Operacion `capturar` pendiente sobre un pago apartado del proveedor falso. */
export function operacionDePrueba(o: Partial<DatosOperacion> = {}): DatosOperacion {
  return {
    operacion_id: UUID_OPERACION,
    tipo: "capturar",
    estado: "pendiente",
    monto: 25000,
    intentos: 0,
    creada_at: new Date().toISOString(),
    orden_id: UUID_ORDEN,
    proveedor: "falso",
    cuenta_externa_id: "acct_falso_vendedor",
    pago_externo_id: null,
    monto_capturado: 0,
    monto_reembolsado: 0,
    ...o,
  };
}

/**
 * RPC de servicio de una operacion en memoria (pagos_datos_operacion y
 * registrar_resultado_operacion) con las reglas del contrato: sin efecto si ya
 * no esta pendiente; `ok` exige pago.
 */
export function respuestasDeOperacion(op: DatosOperacion): Record<string, RespuestaRpcFalsa> {
  let estadoOrden: EstadoOrden = op.tipo === "capturar" ? "captura_pendiente" : "cancelada";
  return {
    pagos_datos_operacion: () => ({ ...op }),
    registrar_resultado_operacion: (a) => {
      let alerta: string | null = null;
      if (op.estado === "pendiente") {
        if (a.p_resultado === "ok") {
          if (!a.p_pago) throw new Error("ok exige p_pago");
          op.estado = "ok";
          if (op.tipo === "capturar") estadoOrden = "cobrada";
        } else if (a.p_resultado === "rechazo") {
          op.estado = "fallo";
          if (op.tipo === "capturar") {
            estadoOrden = "captura_fallida";
            alerta = "captura_fallida";
          }
        } else {
          op.intentos++;
        }
      }
      return { estado_orden: estadoOrden, estado_operacion: op.estado, alerta };
    },
  };
}
