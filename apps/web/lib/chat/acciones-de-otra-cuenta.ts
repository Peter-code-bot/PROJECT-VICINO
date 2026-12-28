/**
 * Las acciones del chat de una cuenta dormida, en el navegador: leer, mandar y
 * ocultar como esa cuenta sin cambiar la activa (D6 y D8 de
 * openspec/changes/chat-multicuentas/design.md).
 *
 * Leer, mandar y ocultar van por POST /api/chat/como con el token de la cuenta
 * solo en `Authorization`, y con `credentials: "omit"`: la cookie es de la
 * cuenta activa y no viaja junto al token de otra. Los mensajes anteriores se
 * leen directo con el cliente de la cuenta.
 *
 * Contesta como sendMessage y hideChat, para que el chat no distinga una
 * cuenta de otra:
 *   - lo que la persona tiene que leer sale como { error };
 *   - red, 5xx o una respuesta que la ruta no da rechazan la promesa, igual que
 *     una accion de servidor caida. El mensaje se queda en su globo, que dice
 *     que no se pudo confirmar, con «Reintentar».
 * `leer` nunca lanza: marcar leido es un efecto secundario de abrir el chat.
 *
 * Los metodos no usan `this`: se pueden pasar sueltos.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ChatAttachment } from "@vicino/shared";
import { z } from "zod";
import { SesionDeCuentaNoDisponible } from "@/lib/cuentas/llavero";
import { reportarMensaje } from "@/lib/observability/reportar";
import type { Database } from "@/types/database.types";
import { mensajesAnteriores, SIN_LOS_ANTERIORES, type ResultadoAnteriores } from "./nucleos/anteriores";
import type { ResultadoEnviar } from "./nucleos/enviar";
import type { ResultadoOcultar } from "./nucleos/ocultar";
import { CUENTA_YA_NO_ESTA, sesionVencida } from "./textos-de-cuenta";

/** Lo que el chat necesita para mandar y paginar, sea de la cuenta activa o de otra. */
export interface AccionesDelChat {
  enviar(
    chatId: string,
    texto: string,
    adjuntos: ChatAttachment[],
    inquiryProductId?: string | null,
    replyToMessageId?: string | null,
    /** La misma en cada intento del mismo mensaje. */
    clave?: string | null,
  ): Promise<ResultadoEnviar>;
  anteriores(chatId: string, cursor: string, limit?: number): Promise<ResultadoAnteriores>;
}

export interface AccionesDeOtraCuenta extends AccionesDelChat {
  /** true solo si la ruta marco el chat como leido. Nunca lanza. */
  leer(chatId: string, signal?: AbortSignal): Promise<boolean>;
  ocultar(chatId: string): Promise<ResultadoOcultar>;
}

export interface DepsAcciones {
  userId: string;
  /** Como se muestra la cuenta (nombreVisible), para el aviso de sesion vencida. */
  nombre: string;
  /** Llavero.token: el token vigente, o SesionDeCuentaNoDisponible. `rechazado`: el que el servidor acaba de rechazar. */
  token(userId: string, rechazado?: string): Promise<string>;
  /** El cliente de Supabase de la cuenta (clienteDeCuenta). */
  supabase: SupabaseClient<Database>;
  fetch?: typeof fetch;
}

const RUTA = "/api/chat/como";

/** El mensaje de cada rechazo reportado: fijo, para que Sentry los agrupe. */
const MENSAJE_RECHAZO = "Accion de otra cuenta rechazada";

type NombreAccion = CuerpoDeLaRuta["accion"] | "anteriores";

/**
 * Un `warning` por accion rechazada: solo la accion y el estado del llavero o
 * el status HTTP, en etiquetas. Sin `extra`: ni tokens, ni ids, ni texto del chat.
 * Corre en el navegador, tambien en la app nativa: por eso reportarMensaje.
 */
function reportarRechazo(accion: NombreAccion, causa: { estado: string } | { status: number }): void {
  const tags = "estado" in causa ? { accion, estado: causa.estado } : { accion, status: String(causa.status) };
  try {
    reportarMensaje(MENSAJE_RECHAZO, { level: "warning", tags });
  } catch {
    // Reportar nunca cambia lo que recibe quien llama: un SDK que lanza se calla.
  }
}

/** El de enforce (lib/rate-limit.ts), que es el que devuelven sendMessage y hideChat. */
const DEMASIADAS_SOLICITUDES = "Demasiadas solicitudes. Espera un momento e intenta de nuevo.";
const MENSAJE_INVALIDO = "Mensaje inválido";
const NO_SE_PUDO_ENVIAR = "No se pudo enviar. Intenta de nuevo.";
const NO_SE_PUDO_OCULTAR = "No se pudo ocultar el chat. Intenta de nuevo.";

/** Lo que contesta la ruta (app/api/chat/como/route.ts) cuando sale bien, y su 422. */
const enviadoSchema = z.object({ ok: z.literal(true), datos: z.object({ id: z.string().min(1) }) });
const hechoSchema = z.object({ ok: z.literal(true) });
// Un { error: "" } no sirve: useOptimisticMutation lo tomaria por exito.
const rechazoSchema = z.object({ error: z.string().min(1) });

type CuerpoDeLaRuta =
  | {
      accion: "enviar";
      chatId: string;
      texto: string;
      adjuntos: ChatAttachment[];
      inquiryProductId?: string | null;
      replyToMessageId?: string | null;
      clave?: string | null;
    }
  | { accion: "leer"; chatId: string }
  | { accion: "ocultar"; chatId: string };

/** Lo que deja una peticion a la ruta, con su reintento, antes de que cada accion lo traduzca. */
type Intento =
  | { tipo: "respuesta"; respuesta: Response }
  /** El llavero no dio token y hay algo que decirle a la persona. */
  | { tipo: "aviso"; texto: string }
  /** El servidor rechazo tambien el token renovado. */
  | { tipo: "rechazado" };

/**
 * El token, o el aviso si el llavero no lo da: «vencida» y «fuera» son
 * avisos para la persona. Lo demas (sin_red, en_cambio, activa o cualquier
 * otro error) se relanza: la accion rechaza, como una accion de servidor caida.
 */
async function tokenOAviso(pedir: () => Promise<string>, nombre: string, accion: NombreAccion): Promise<{ token: string } | { aviso: string }> {
  try {
    return { token: await pedir() };
  } catch (error) {
    if (error instanceof SesionDeCuentaNoDisponible) {
      reportarRechazo(accion, { estado: error.estado });
      if (error.estado === "vencida") return { aviso: sesionVencida(nombre) };
      if (error.estado === "fuera") return { aviso: CUENTA_YA_NO_ESTA };
    }
    throw error;
  }
}

/**
 * `pedir()` sin pasar de la señal: ya abortada, ni se llama; abortada mientras
 * se espera, rechaza en el acto con su motivo. Lo que `pedir` conteste despues
 * se descarta sin reporte: quien llamo ya se fue. Sin señal, `pedir()` tal cual.
 */
function sinPasarDeLaSenal<T>(pedir: () => Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return pedir();
  const motivo = (): unknown => signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
  if (signal.aborted) return Promise.reject(motivo());
  return new Promise<T>((resolver, rechazar) => {
    const alAbortar = (): void => rechazar(motivo());
    signal.addEventListener("abort", alAbortar, { once: true });
    Promise.resolve().then(pedir)
      .then(resolver, rechazar)
      .finally(() => signal.removeEventListener("abort", alAbortar));
  });
}

/** El cuerpo de la respuesta si tiene la forma esperada; si no es JSON o no la tiene, null. */
async function cuerpoValido<T>(respuesta: Response, esquema: z.ZodType<T>): Promise<T | null> {
  try {
    const parsed = esquema.safeParse(await respuesta.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Una respuesta que la ruta no da asi: 5xx, el 404 del interruptor apagado, un proxy o un portal cautivo. */
function respuestaInesperada(respuesta: Response, accion: NombreAccion): Error {
  reportarRechazo(accion, { status: respuesta.status });
  return new Error(`Respuesta inesperada del servidor (${respuesta.status})`);
}

/**
 * Lo que la ruta contesta a `leer` sin ser un fallo: el limite de uso (429) y,
 * como en enviar y ocultar, un 422 solo si su cuerpo trae `{ error }` valido.
 * marcarLeido nunca contesta 422, asi que uno fuera de contrato se reporta.
 */
async function esRespuestaEsperadaDeLeer(respuesta: Response): Promise<boolean> {
  if (respuesta.status === 429) return true;
  return respuesta.status === 422 && (await cuerpoValido(respuesta, rechazoSchema)) !== null;
}

/** 429, 400 y 422 con los textos de la accion de servidor (solo el 400 se reporta). Cualquier otra respuesta rechaza. */
async function errorDeLaRuta(respuesta: Response, accion: NombreAccion): Promise<{ error: string }> {
  if (respuesta.status === 429) return { error: DEMASIADAS_SOLICITUDES };
  if (respuesta.status === 400) {
    // El cliente siempre arma un cuerpo valido: un 400 es un contrato roto o un
    // cliente viejo, y la persona solo ve «Mensaje invalido». Se reporta.
    reportarRechazo(accion, { status: 400 });
    return { error: MENSAJE_INVALIDO };
  }
  if (respuesta.status === 422) {
    const rechazo = await cuerpoValido(respuesta, rechazoSchema);
    if (rechazo) return { error: rechazo.error };
  }
  throw respuestaInesperada(respuesta, accion);
}

export function accionesDeOtraCuenta(deps: DepsAcciones): AccionesDeOtraCuenta {
  const { userId, nombre, token, supabase } = deps;

  function pedirALaRuta(tokenDeLaCuenta: string, cuerpo: string, signal: AbortSignal | undefined): Promise<Response> {
    // Llamada suelta y no deps.fetch(...): el fetch del navegador con otro `this` lanza "Illegal invocation".
    const transporte = deps.fetch ?? fetch;
    return transporte(RUTA, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenDeLaCuenta}`, "Content-Type": "application/json" },
      body: cuerpo,
      credentials: "omit",
      cache: "no-store",
      signal,
    });
  }

  /**
   * Una peticion a la ruta; con un 401, un token renovado y un solo reintento.
   * Con `signal`, tampoco se espera al llavero mas alla del aborto: puede
   * tardar (el candado de la cuenta lo tiene otra pestaña).
   */
  async function intentar(cuerpo: CuerpoDeLaRuta, signal?: AbortSignal): Promise<Intento> {
    const texto = JSON.stringify(cuerpo);
    const primero = await tokenOAviso(() => sinPasarDeLaSenal(() => token(userId), signal), nombre, cuerpo.accion);
    if ("aviso" in primero) return { tipo: "aviso", texto: primero.aviso };
    const respuesta = await pedirALaRuta(primero.token, texto, signal);
    if (respuesta.status !== 401) return { tipo: "respuesta", respuesta };

    // El servidor rechazo ese token: el llavero lo renueva, o dice que la cuenta ya no sirve.
    const renovado = await tokenOAviso(() => sinPasarDeLaSenal(() => token(userId, primero.token), signal), nombre, cuerpo.accion);
    if ("aviso" in renovado) return { tipo: "aviso", texto: renovado.aviso };
    const otra = await pedirALaRuta(renovado.token, texto, signal);
    if (otra.status !== 401) return { tipo: "respuesta", respuesta: otra };
    reportarRechazo(cuerpo.accion, { status: 401 });
    return { tipo: "rechazado" };
  }

  return {
    async enviar(chatId, texto, adjuntos, inquiryProductId, replyToMessageId, clave) {
      // El texto va tal cual: el nucleo lo limpia una sola vez en el servidor.
      const intento = await intentar({ accion: "enviar", chatId, texto, adjuntos, inquiryProductId, replyToMessageId, clave });
      if (intento.tipo === "aviso") return { error: intento.texto };
      if (intento.tipo === "rechazado") return { error: NO_SE_PUDO_ENVIAR };
      if (intento.respuesta.status !== 200) return errorDeLaRuta(intento.respuesta, "enviar");
      const enviado = await cuerpoValido(intento.respuesta, enviadoSchema);
      if (!enviado) throw respuestaInesperada(intento.respuesta, "enviar");
      return { success: true, data: { id: enviado.datos.id } };
    },

    async ocultar(chatId) {
      const intento = await intentar({ accion: "ocultar", chatId });
      if (intento.tipo === "aviso") return { error: intento.texto };
      if (intento.tipo === "rechazado") return { error: NO_SE_PUDO_OCULTAR };
      if (intento.respuesta.status !== 200) return errorDeLaRuta(intento.respuesta, "ocultar");
      if (!(await cuerpoValido(intento.respuesta, hechoSchema))) throw respuestaInesperada(intento.respuesta, "ocultar");
      return { success: true };
    },

    async leer(chatId, signal) {
      // Ya abortada (otro chat, segundo plano): ni token ni red.
      if (signal?.aborted) return false;
      try {
        const intento = await intentar({ accion: "leer", chatId }, signal);
        if (intento.tipo !== "respuesta") return false;
        if (intento.respuesta.status !== 200 || (await cuerpoValido(intento.respuesta, hechoSchema)) === null) {
          // Abortada mientras se leia la respuesta: no es un rechazo del servidor.
          // El 429 es una respuesta esperada, como en enviar y ocultar: leer corre
          // en cada chat y cada mensaje, y un limite avisaria sin parar. Un 422 lo
          // es solo con su cuerpo valido; si no, el contrato esta roto y se reporta.
          // La lectura del cuerpo de un 422 va primero: el aborto se mira despues de ella.
          if (!(await esRespuestaEsperadaDeLeer(intento.respuesta)) && !signal?.aborted) {
            reportarRechazo("leer", { status: intento.respuesta.status });
          }
          return false;
        }
        return true;
      } catch {
        // Red, abortado o sin token: se reintenta con el siguiente mensaje o al
        // volver a primer plano (useVisibleChatRead).
        return false;
      }
    },

    async anteriores(chatId, cursor, limit) {
      // El cliente de la cuenta pide su token por su cuenta y, si el llavero no lo da, la causa se
      // pierde dentro de mensajesAnteriores. Se le pregunta antes, como a las demas acciones: sin
      // token no hay que leer, y tokenOAviso ya lo reporto.
      try {
        const pedido = await tokenOAviso(() => token(userId), nombre, "anteriores");
        if ("aviso" in pedido) return { items: [], nextCursor: null, error: pedido.aviso };
      } catch (error) {
        if (error instanceof SesionDeCuentaNoDisponible) return { items: [], nextCursor: null, error: SIN_LOS_ANTERIORES };
        // Lo que no es del llavero lo vuelve a encontrar el cliente, y ahi se reporta.
      }
      return mensajesAnteriores({ supabase, userId }, { chatId, cursor, limit });
    },
  };
}
