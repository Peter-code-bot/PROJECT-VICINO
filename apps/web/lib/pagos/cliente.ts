import type { SupabaseClient } from "@supabase/supabase-js";
import type { ZodType } from "zod";
import { z } from "zod";
import type { Database } from "@/types/database.types";
import { hintDeErrorRpc, normalizarHint, type HintPagos } from "./errores";
import {
  codigoReveladoSchema,
  datosCrearOrdenSchema,
  datosEstadoAltaSchema,
  datosEstadoOrdenSchema,
  datosIniciarAltaSchema,
  datosPrepararPagoSchema,
  type CodigoRevelado,
  type DatosCrearOrden,
  type DatosEstadoAlta,
  type DatosEstadoOrden,
  type DatosIniciarAlta,
  type DatosPrepararPago,
  type MotivoCancelacion,
  type MotivoReclamo,
} from "./tipos";

/**
 * Cliente de la web para Pago al recibir. Habla con las Edge Functions
 * (functions.invoke lleva la sesion del usuario) y con las RPC de cliente.
 *
 * NUNCA LANZA: todo vuelve como ResultadoPagos, y `error` es siempre un hint
 * de la lista del contrato (lo desconocido -> error_interno), listo para
 * mensajePagos. Ni el texto de Postgres ni el del proveedor llegan a la
 * pantalla. Las respuestas se validan con zod: una forma inesperada es
 * error_interno, no una pantalla a medias.
 *
 * Nada de aqui registra el codigo de entrega ni los textos del reclamo.
 */

export type ResultadoPagos<T> = { ok: true; datos: T } | { ok: false; error: string; datos?: Record<string, unknown> };

export interface ClientePagos {
  crearOrden(saleId: string): Promise<ResultadoPagos<DatosCrearOrden>>;
  prepararPago(ordenId: string): Promise<ResultadoPagos<DatosPrepararPago>>;
  sincronizar(ordenId: string): Promise<ResultadoPagos<DatosEstadoOrden>>;
  entregar(ordenId: string, codigo: string): Promise<ResultadoPagos<DatosEstadoOrden>>;
  cancelar(ordenId: string, motivo?: MotivoCancelacion): Promise<ResultadoPagos<DatosEstadoOrden>>;
  iniciarAlta(): Promise<ResultadoPagos<DatosIniciarAlta>>;
  estadoAlta(): Promise<ResultadoPagos<DatosEstadoAlta>>;
  revelarCodigo(ordenId: string): Promise<ResultadoPagos<CodigoRevelado>>;
  abrirReclamo(i: {
    ordenId: string;
    motivo: MotivoReclamo;
    descripcion: string;
    evidencia: string[];
  }): Promise<ResultadoPagos<{ reclamoId: string }>>;
  responderReclamo(reclamoId: string, respuesta: string): Promise<ResultadoPagos<null>>;
  puedeOfrecer(saleId: string): Promise<ResultadoPagos<boolean>>;
}

type FuncionPagos = "pagos-reserva" | "pagos-entrega" | "pagos-cancelar" | "pagos-alta-vendedor";

const fallo = (error: HintPagos, datos?: Record<string, unknown>): { ok: false; error: string; datos?: Record<string, unknown> } =>
  datos === undefined ? { ok: false, error } : { ok: false, error, datos };

const esObjeto = (valor: unknown): valor is Record<string, unknown> =>
  valor !== null && typeof valor === "object" && !Array.isArray(valor);

/**
 * El cuerpo de un error de funcion: {ok: false, error: <hint>, datos?}. Lo trae
 * el Response que FunctionsHttpError guarda en `context`. Un 401 del gateway de
 * Supabase (verify_jwt, JWT vencido) no lleva esa forma: se lee como sesion
 * vencida. Cualquier otra cosa -> error_interno.
 */
async function errorDeFuncion(error: unknown): Promise<{ ok: false; error: string; datos?: Record<string, unknown> }> {
  const contexto = esObjeto(error) ? error.context : undefined;
  const esRespuesta =
    error instanceof Error && error.name === "FunctionsHttpError" && contexto instanceof Response;
  if (!esRespuesta) return fallo("error_interno");
  const respuesta = contexto as Response;
  let cuerpo: unknown = null;
  try {
    cuerpo = await respuesta.clone().json();
  } catch {
    cuerpo = null;
  }
  if (esObjeto(cuerpo) && cuerpo.ok === false && typeof cuerpo.error === "string") {
    const hint = normalizarHint(cuerpo.error);
    return hint !== "error_interno" && esObjeto(cuerpo.datos) ? fallo(hint, cuerpo.datos) : fallo(hint);
  }
  return fallo(respuesta.status === 401 ? "sesion_invalida" : "error_interno");
}

export function crearClientePagos(supabase: SupabaseClient<Database>): ClientePagos {
  async function invocar<T>(funcion: FuncionPagos, cuerpo: Record<string, unknown>, esquema: ZodType<T>): Promise<ResultadoPagos<T>> {
    try {
      const { data, error } = await supabase.functions.invoke(funcion, { body: cuerpo });
      if (error) return await errorDeFuncion(error);
      if (!esObjeto(data) || data.ok !== true) return fallo("error_interno");
      const datos = esquema.safeParse(data.datos);
      return datos.success ? { ok: true, datos: datos.data } : fallo("error_interno");
    } catch {
      return fallo("error_interno");
    }
  }

  /** Un PostgrestError con hint del contrato lo conserva; uno de red o sin hint es error_interno. */
  async function rpc<T>(llamada: () => PromiseLike<{ data: unknown; error: unknown }>, esquema: ZodType<T>): Promise<ResultadoPagos<T>> {
    try {
      const { data, error } = await llamada();
      if (error) return fallo(hintDeErrorRpc(error));
      const datos = esquema.safeParse(data);
      return datos.success ? { ok: true, datos: datos.data } : fallo("error_interno");
    } catch {
      return fallo("error_interno");
    }
  }

  return {
    crearOrden: (saleId) => invocar("pagos-reserva", { accion: "crear", saleId }, datosCrearOrdenSchema),
    prepararPago: (ordenId) => invocar("pagos-reserva", { accion: "pagar", ordenId }, datosPrepararPagoSchema),
    sincronizar: (ordenId) => invocar("pagos-reserva", { accion: "sincronizar", ordenId }, datosEstadoOrdenSchema),
    // El codigo viaja solo en el cuerpo de la peticion a la funcion.
    entregar: (ordenId, codigo) => invocar("pagos-entrega", { ordenId, codigo }, datosEstadoOrdenSchema),
    cancelar: (ordenId, motivo) =>
      invocar("pagos-cancelar", motivo === undefined ? { ordenId } : { ordenId, motivo }, datosEstadoOrdenSchema),
    iniciarAlta: () => invocar("pagos-alta-vendedor", { accion: "iniciar" }, datosIniciarAltaSchema),
    estadoAlta: () => invocar("pagos-alta-vendedor", { accion: "estado" }, datosEstadoAltaSchema),
    revelarCodigo: (ordenId) =>
      rpc(() => supabase.rpc("revelar_codigo_entrega", { p_orden_id: ordenId }), codigoReveladoSchema),
    abrirReclamo: async ({ ordenId, motivo, descripcion, evidencia }) => {
      const resultado = await rpc(
        () =>
          supabase.rpc("abrir_reclamo_orden", {
            p_orden_id: ordenId,
            p_motivo: motivo,
            p_descripcion: descripcion,
            p_evidencia: evidencia,
          }),
        z.string().uuid(),
      );
      return resultado.ok ? { ok: true, datos: { reclamoId: resultado.datos } } : resultado;
    },
    responderReclamo: (reclamoId, respuesta) =>
      rpc(() => supabase.rpc("responder_reclamo_orden", { p_reclamo_id: reclamoId, p_respuesta: respuesta }), z.unknown().transform(() => null)),
    puedeOfrecer: (saleId) => rpc(() => supabase.rpc("pagos_puede_ofrecer", { p_sale_id: saleId }), z.boolean()),
  };
}
