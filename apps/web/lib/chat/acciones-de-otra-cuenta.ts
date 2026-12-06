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
 *     una accion de servidor caida, y la caja conserva el texto.
 * `leer` nunca lanza: marcar leido es un efecto secundario de abrir el chat.
 *
 * Los metodos no usan `this`: se pueden pasar sueltos.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ChatAttachment } from "@vicino/shared";
import { z } from "zod";
import { SesionDeCuentaNoDisponible } from "@/lib/cuentas/llavero";
import type { Database } from "@/types/database.types";
import { mensajesAnteriores, type ResultadoAnteriores } from "./nucleos/anteriores";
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
async function tokenOAviso(pedir: () => Promise<string>, nombre: string): Promise<{ token: string } | { aviso: string }> {
  try {
    return { token: await pedir() };
  } catch (error) {
    if (error instanceof SesionDeCuentaNoDisponible) {
      if (error.estado === "vencida") return { aviso: sesionVencida(nombre) };
      if (error.estado === "fuera") return { aviso: CUENTA_YA_NO_ESTA };
    }
    throw error;
  }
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
function respuestaInesperada(respuesta: Response): Error {
  return new Error(`Respuesta inesperada del servidor (${respuesta.status})`);
}

/** 429, 400 y 422 con los textos de la accion de servidor. Cualquier otra respuesta rechaza. */
async function errorDeLaRuta(respuesta: Response): Promise<{ error: string }> {
  if (respuesta.status === 429) return { error: DEMASIADAS_SOLICITUDES };
  if (respuesta.status === 400) return { error: MENSAJE_INVALIDO };
  if (respuesta.status === 422) {
    const rechazo = await cuerpoValido(respuesta, rechazoSchema);
    if (rechazo) return { error: rechazo.error };
  }
  throw respuestaInesperada(respuesta);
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

  /** Una peticion a la ruta; con un 401, un token renovado y un solo reintento. */
  async function intentar(cuerpo: CuerpoDeLaRuta, signal?: AbortSignal): Promise<Intento> {
    const texto = JSON.stringify(cuerpo);
    const primero = await tokenOAviso(() => token(userId), nombre);
    if ("aviso" in primero) return { tipo: "aviso", texto: primero.aviso };
    const respuesta = await pedirALaRuta(primero.token, texto, signal);
    if (respuesta.status !== 401) return { tipo: "respuesta", respuesta };

    // El servidor rechazo ese token: el llavero lo renueva, o dice que la cuenta ya no sirve.
    const renovado = await tokenOAviso(() => token(userId, primero.token), nombre);
    if ("aviso" in renovado) return { tipo: "aviso", texto: renovado.aviso };
    const otra = await pedirALaRuta(renovado.token, texto, signal);
    return otra.status === 401 ? { tipo: "rechazado" } : { tipo: "respuesta", respuesta: otra };
  }

  return {
    async enviar(chatId, texto, adjuntos, inquiryProductId, replyToMessageId) {
      // El texto va tal cual: el nucleo lo limpia una sola vez en el servidor.
      const intento = await intentar({ accion: "enviar", chatId, texto, adjuntos, inquiryProductId, replyToMessageId });
      if (intento.tipo === "aviso") return { error: intento.texto };
      if (intento.tipo === "rechazado") return { error: NO_SE_PUDO_ENVIAR };
      if (intento.respuesta.status !== 200) return errorDeLaRuta(intento.respuesta);
      const enviado = await cuerpoValido(intento.respuesta, enviadoSchema);
      if (!enviado) throw respuestaInesperada(intento.respuesta);
      return { success: true, data: { id: enviado.datos.id } };
    },

    async ocultar(chatId) {
      const intento = await intentar({ accion: "ocultar", chatId });
      if (intento.tipo === "aviso") return { error: intento.texto };
      if (intento.tipo === "rechazado") return { error: NO_SE_PUDO_OCULTAR };
      if (intento.respuesta.status !== 200) return errorDeLaRuta(intento.respuesta);
      if (!(await cuerpoValido(intento.respuesta, hechoSchema))) throw respuestaInesperada(intento.respuesta);
      return { success: true };
    },

    async leer(chatId, signal) {
      try {
        const intento = await intentar({ accion: "leer", chatId }, signal);
        if (intento.tipo !== "respuesta" || intento.respuesta.status !== 200) return false;
        return (await cuerpoValido(intento.respuesta, hechoSchema)) !== null;
      } catch {
        // Red, abortado o sin token: se reintenta con el siguiente mensaje o al
        // volver a primer plano (useVisibleChatRead).
        return false;
      }
    },

    anteriores(chatId, cursor, limit) {
      return mensajesAnteriores({ supabase, userId }, { chatId, cursor, limit });
    },
  };
}
