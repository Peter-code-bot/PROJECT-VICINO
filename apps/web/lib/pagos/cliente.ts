import type { SupabaseClient } from "@supabase/supabase-js";
import type { ZodType } from "zod";
import { z } from "zod";
import { conTope, esTope } from "@/lib/auth/con-tope";
import type { Database } from "@/types/database.types";
import { hintDeErrorRpc, normalizarHint, SIN_RESPUESTA, type HintPagos } from "./errores";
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
 * de la lista del contrato (lo desconocido -> error_interno) o SIN_RESPUESTA,
 * listo para mensajePagos. Ni el texto de Postgres ni el del proveedor llegan a la
 * pantalla. Las respuestas se validan con zod: una forma inesperada es
 * error_interno, no una pantalla a medias.
 *
 * SIEMPRE CONTESTA: con mala señal la respuesta puede no llegar nunca, y la
 * tarjeta se quedaba girando sin botones. A los 20 segundos vuelve sola.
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

/** Que se contesta al vencer el plazo. Si no se pidio ningun cambio basta con volver a pedirlo. */
type AlVencer = typeof SIN_RESPUESTA | "error_interno";

const fallo = (error: HintPagos | typeof SIN_RESPUESTA, datos?: Record<string, unknown>): { ok: false; error: string; datos?: Record<string, unknown> } =>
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

/** El plazo no cancela nada: el servidor puede terminar despues. Por eso repetir tiene que ser seguro alla. */
async function conPlazo<T>(llamada: () => Promise<ResultadoPagos<T>>, alVencer: AlVencer): Promise<ResultadoPagos<T>> {
  try {
    return await conTope(llamada());
  } catch (error: unknown) {
    return fallo(esTope(error) ? alVencer : "error_interno");
  }
}

export function crearClientePagos(supabase: SupabaseClient<Database>): ClientePagos {
  function invocar<T>(
    funcion: FuncionPagos,
    cuerpo: Record<string, unknown>,
    esquema: ZodType<T>,
    alVencer: AlVencer = "error_interno",
  ): Promise<ResultadoPagos<T>> {
    return conPlazo(async () => {
      const { data, error } = await supabase.functions.invoke(funcion, { body: cuerpo });
      if (error) return await errorDeFuncion(error);
      if (!esObjeto(data) || data.ok !== true) return fallo("error_interno");
      const datos = esquema.safeParse(data.datos);
      return datos.success ? { ok: true, datos: datos.data } : fallo("error_interno");
    }, alVencer);
  }

  /** Un PostgrestError con hint del contrato lo conserva; uno de red o sin hint es error_interno. */
  function rpc<T>(
    llamada: () => PromiseLike<{ data: unknown; error: unknown }>,
    esquema: ZodType<T>,
    alVencer: AlVencer = "error_interno",
  ): Promise<ResultadoPagos<T>> {
    return conPlazo(async () => {
      const { data, error } = await llamada();
      if (error) return fallo(hintDeErrorRpc(error));
      const datos = esquema.safeParse(data);
      return datos.success ? { ok: true, datos: datos.data } : fallo("error_interno");
    }, alVencer);
  }

  return {
    crearOrden: (saleId) => invocar("pagos-reserva", { accion: "crear", saleId }, datosCrearOrdenSchema, SIN_RESPUESTA),
    prepararPago: (ordenId) => invocar("pagos-reserva", { accion: "pagar", ordenId }, datosPrepararPagoSchema),
    sincronizar: (ordenId) => invocar("pagos-reserva", { accion: "sincronizar", ordenId }, datosEstadoOrdenSchema),
    // El codigo viaja solo en el cuerpo de la peticion a la funcion.
    entregar: (ordenId, codigo) => invocar("pagos-entrega", { ordenId, codigo }, datosEstadoOrdenSchema, SIN_RESPUESTA),
    cancelar: (ordenId, motivo) =>
      invocar("pagos-cancelar", motivo === undefined ? { ordenId } : { ordenId, motivo }, datosEstadoOrdenSchema, SIN_RESPUESTA),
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
        SIN_RESPUESTA,
      );
      return resultado.ok ? { ok: true, datos: { reclamoId: resultado.datos } } : resultado;
    },
    responderReclamo: (reclamoId, respuesta) =>
      rpc(
        () => supabase.rpc("responder_reclamo_orden", { p_reclamo_id: reclamoId, p_respuesta: respuesta }),
        z.unknown().transform(() => null),
        SIN_RESPUESTA,
      ),
    puedeOfrecer: (saleId) => rpc(() => supabase.rpc("pagos_puede_ofrecer", { p_sale_id: saleId }), z.boolean()),
  };
}
