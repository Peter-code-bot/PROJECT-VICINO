import type { SupabaseClient } from "@supabase/supabase-js";
import type { ZodType } from "zod";
import { z } from "zod";
import { conTope, esTope } from "@/lib/auth/con-tope";
import { esFalloDeRed } from "@/lib/net/fallo-de-red";
import type { Database } from "@/types/database.types";
import { hintDeErrorRpc, normalizarHint, SIN_CONEXION, SIN_CONEXION_EN_DUDA, SIN_RESPUESTA, type HintPagos } from "./errores";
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
 * de la lista del contrato (lo desconocido -> error_interno) o uno de los que
 * pone la web cuando nadie contesta (SiNoContestan), listo para mensajePagos.
 * Ni el texto de Postgres ni el del proveedor llegan a la pantalla. Las
 * respuestas se validan con zod: una forma inesperada es error_interno, no una
 * pantalla a medias.
 *
 * SIEMPRE CONTESTA: con mala señal la respuesta puede no llegar nunca, y la
 * tarjeta se quedaba girando sin botones. A los 20 segundos vuelve sola.
 *
 * UN CORTE NO ES UN ERROR DEL SERVIDOR: a quien se queda sin señal al entregar
 * se le dice que es su conexion, y de lo que cambia algo, que pudo hacerse.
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

/** Que se contesta si nadie contesta: al vencer el plazo, o al cortarse la llamada. */
interface SiNoContestan {
  alVencer: typeof SIN_RESPUESTA | "error_interno";
  alCortarse: typeof SIN_CONEXION | typeof SIN_CONEXION_EN_DUDA;
}
/** Solo trae algo para la pantalla: basta con volver a pedirlo. */
const SOLO_TRAE: SiNoContestan = { alVencer: "error_interno", alCortarse: SIN_CONEXION };
/** Pide un cambio: pudo hacerse aunque aqui no se sepa. */
const CAMBIA_ALGO: SiNoContestan = { alVencer: SIN_RESPUESTA, alCortarse: SIN_CONEXION_EN_DUDA };

const fallo = (
  error: HintPagos | SiNoContestan["alVencer" | "alCortarse"],
  datos?: Record<string, unknown>,
): { ok: false; error: string; datos?: Record<string, unknown> } => (datos === undefined ? { ok: false, error } : { ok: false, error, datos });

const esObjeto = (valor: unknown): valor is Record<string, unknown> =>
  valor !== null && typeof valor === "object" && !Array.isArray(valor);

/**
 * La peticion no llego, o su respuesta se quedo a la mitad. En los dos casos el
 * navegador da un TypeError: functions.invoke lo guarda en `context` y PostgREST
 * lo devuelve escrito, "TypeError: Failed to fetch". Se mira el nombre y no el
 * texto, que iOS escribe en el idioma del telefono. Una respuesta que no es JSON
 * da un SyntaxError: ahi el servidor si contesto.
 */
function seCorto(error: unknown): boolean {
  if (!esObjeto(error)) return false;
  if (error.name === "FunctionsFetchError") return seCorto(error.context);
  const escrito = /^(TypeError|AbortError): ([^]*)$/.exec(String(error.message));
  const causa = escrito ? Object.assign(new Error(escrito[2]), { name: escrito[1] }) : error;
  return causa.name === "TypeError" || esFalloDeRed(causa);
}

/** Lo dice el telefono. Al reves no sirve: con mala señal tambien contesta que hay red. */
const sinRed = (): boolean => typeof navigator !== "undefined" && navigator.onLine === false;

/**
 * El cuerpo de un error de funcion: {ok: false, error: <hint>, datos?}. Lo trae
 * el Response que FunctionsHttpError guarda en `context`. Un 401 del gateway de
 * Supabase (verify_jwt, JWT vencido) no lleva esa forma: se lee como sesion
 * vencida. Cualquier otra respuesta -> error_interno; sin respuesta, o cortada
 * al leerla, `alCortarse`.
 */
async function errorDeFuncion(
  error: unknown,
  alCortarse: SiNoContestan["alCortarse"],
): Promise<{ ok: false; error: string; datos?: Record<string, unknown> }> {
  const contexto = esObjeto(error) ? error.context : undefined;
  const esRespuesta =
    error instanceof Error && error.name === "FunctionsHttpError" && contexto instanceof Response;
  if (!esRespuesta) return fallo(seCorto(error) ? alCortarse : "error_interno");
  const respuesta = contexto as Response;
  let cuerpo: unknown = null;
  try {
    cuerpo = await respuesta.clone().json();
  } catch (causa: unknown) {
    if (seCorto(causa)) return fallo(alCortarse);
  }
  if (esObjeto(cuerpo) && cuerpo.ok === false && typeof cuerpo.error === "string") {
    const hint = normalizarHint(cuerpo.error);
    return hint !== "error_interno" && esObjeto(cuerpo.datos) ? fallo(hint, cuerpo.datos) : fallo(hint);
  }
  return fallo(respuesta.status === 401 ? "sesion_invalida" : "error_interno");
}

/** El plazo no cancela nada: el servidor puede terminar despues. Por eso repetir tiene que ser seguro alla. */
async function conPlazo<T>(llamada: () => Promise<ResultadoPagos<T>>, siNoContestan: SiNoContestan): Promise<ResultadoPagos<T>> {
  try {
    return await conTope(llamada());
  } catch (error: unknown) {
    // Con la sesion vencida y sin red, supabase-js se pasa el plazo intentando renovarla: no llega a dar un corte.
    if (esFalloDeRed(error) || (esTope(error) && sinRed())) return fallo(siNoContestan.alCortarse);
    return fallo(esTope(error) ? siNoContestan.alVencer : "error_interno");
  }
}

export function crearClientePagos(supabase: SupabaseClient<Database>): ClientePagos {
  function invocar<T>(
    funcion: FuncionPagos,
    cuerpo: Record<string, unknown>,
    esquema: ZodType<T>,
    siNoContestan: SiNoContestan = SOLO_TRAE,
  ): Promise<ResultadoPagos<T>> {
    return conPlazo(async () => {
      const { data, error } = await supabase.functions.invoke(funcion, { body: cuerpo });
      if (error) return await errorDeFuncion(error, siNoContestan.alCortarse);
      if (!esObjeto(data) || data.ok !== true) return fallo("error_interno");
      const datos = esquema.safeParse(data.datos);
      return datos.success ? { ok: true, datos: datos.data } : fallo("error_interno");
    }, siNoContestan);
  }

  /** Un PostgrestError con hint del contrato lo conserva; sin hint es error_interno. La falta de red llega como un error mas. */
  function rpc<T>(
    llamada: () => PromiseLike<{ data: unknown; error: unknown }>,
    esquema: ZodType<T>,
    siNoContestan: SiNoContestan = SOLO_TRAE,
  ): Promise<ResultadoPagos<T>> {
    return conPlazo(async () => {
      const { data, error } = await llamada();
      if (error) return fallo(seCorto(error) ? siNoContestan.alCortarse : hintDeErrorRpc(error));
      const datos = esquema.safeParse(data);
      return datos.success ? { ok: true, datos: datos.data } : fallo("error_interno");
    }, siNoContestan);
  }

  return {
    crearOrden: (saleId) => invocar("pagos-reserva", { accion: "crear", saleId }, datosCrearOrdenSchema, CAMBIA_ALGO),
    prepararPago: (ordenId) => invocar("pagos-reserva", { accion: "pagar", ordenId }, datosPrepararPagoSchema),
    sincronizar: (ordenId) => invocar("pagos-reserva", { accion: "sincronizar", ordenId }, datosEstadoOrdenSchema),
    // El codigo viaja solo en el cuerpo de la peticion a la funcion.
    entregar: (ordenId, codigo) => invocar("pagos-entrega", { ordenId, codigo }, datosEstadoOrdenSchema, CAMBIA_ALGO),
    cancelar: (ordenId, motivo) =>
      invocar("pagos-cancelar", motivo === undefined ? { ordenId } : { ordenId, motivo }, datosEstadoOrdenSchema, CAMBIA_ALGO),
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
        CAMBIA_ALGO,
      );
      return resultado.ok ? { ok: true, datos: { reclamoId: resultado.datos } } : resultado;
    },
    responderReclamo: (reclamoId, respuesta) =>
      rpc(
        () => supabase.rpc("responder_reclamo_orden", { p_reclamo_id: reclamoId, p_respuesta: respuesta }),
        z.unknown().transform(() => null),
        CAMBIA_ALGO,
      ),
    puedeOfrecer: (saleId) => rpc(() => supabase.rpc("pagos_puede_ofrecer", { p_sale_id: saleId }), z.boolean()),
  };
}
