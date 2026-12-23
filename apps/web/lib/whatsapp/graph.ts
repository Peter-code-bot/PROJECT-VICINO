/**
 * Cliente minimo de la Cloud API de WhatsApp (Graph API de Meta) para lo que
 * usa la bandeja: mandar un texto y confirmar lectura.
 *
 * Fuentes (consultadas el 8-nov-2026):
 *   - Referencia Messages: POST /{version}/{phone_number_id}/messages con
 *     Authorization: Bearer <token>; respuesta {messages: [{id}]}.
 *   - Text messages: text.body hasta 4096 caracteres; preview_url opcional.
 *   - Mark as read: mismo endpoint con {status: "read", message_id}.
 *   - Formato de `to`: Meta recomienda SIEMPRE el "+" y la lada; sin "+"
 *     puede anteponer la lada del numero del negocio y entregar a otro
 *     numero. Los webhooks traen wa_id SIN "+", asi que aqui se antepone.
 *   - Quien no ensena su numero (consultado el 23-dic-2026): en lugar de `to`
 *     va `recipient` con el identificador que da Meta (el BSUID, US.1349...).
 *   - Errores: {error: {message, type, code, error_subcode, error_data:
 *     {details}, fbtrace_id}}; Meta pide decidir por `code` y `details`.
 *
 * Solo servidor: recibe el token como parametro y nunca lo registra. Las
 * frases para la persona viven en presentacion.ts, que si puede ir al cliente.
 */
import "server-only";

import { MENSAJE_SIN_CONFIRMAR, TEXTO_MAXIMO_WHATSAPP, mensajeParaUsuario } from "./presentacion";

export { TEXTO_MAXIMO_WHATSAPP, mensajeParaUsuario };

export interface ClienteGraph {
  token: string;
  version: string;
  baseUrl: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export type ResultadoEnvioWhatsApp =
  | { ok: true; wamid: string }
  | {
      ok: false;
      codigo: number | null;
      detalle: string;
      mensajeUsuario: string;
      /**
       * true cuando NO se sabe si el mensaje salio (sin respuesta, tiempo
       * agotado, Meta fallo por dentro, o respondio 2xx sin un identificador
       * usable). En ese caso el mensaje debe quedar 'pendiente', nunca
       * 'fallido': reenviarlo podria duplicarlo en el telefono del cliente.
       */
      sinConfirmar: boolean;
    };

/**
 * A quien va: su numero como lo da Meta (digitos con lada, sin "+") o, si no lo
 * ensena, el identificador que da Meta en su lugar. Nunca los dos.
 */
type Destinatario = { waId: string; bsuid?: undefined } | { waId?: undefined; bsuid: string };

export type EnvioTexto = Destinatario & {
  phoneNumberId: string;
  texto: string;
  /**
   * El id del mensaje en nuestra base. Meta lo repite en cada estado del envio, y con
   * el se reconoce el mensaje aunque no hayamos recibido su wamid.
   */
  idPropio: string;
  /** wamid del mensaje al que se responde, si se quiere citar. */
  respondeA?: string | null;
};

const RE_PHONE_NUMBER_ID = /^[0-9]{5,32}$/;
const RE_WA_ID = /^[1-9][0-9]{6,15}$/;
const RE_BSUID = /^[A-Z]{2}\.(?:ENT\.)?[A-Za-z0-9]{1,128}$/;
const RE_WAMID = /^[A-Za-z0-9._+/=-]{10,200}$/;
const TIMEOUT_POR_DEFECTO_MS = 15_000;

/**
 * Codigos con los que Meta reconoce una falla suya sin decir la causa: 1 (posible
 * error del servidor), 2 y 131016 (servicio caido) y 131000 (error desconocido al
 * enviar). Los demas explican un rechazo. Tabla de errores de la Cloud API,
 * consultada el 22-dic-2026.
 */
const CODIGOS_DE_FALLO_INTERNO = new Set([1, 2, 131000, 131016]);

interface ErrorGraph {
  message?: unknown;
  code?: unknown;
  error_subcode?: unknown;
  error_data?: { details?: unknown } | null;
  fbtrace_id?: unknown;
}

/**
 * El detalle va a Sentry y a la base. Meta puede repetir en su texto el token
 * («Malformed access token …», entero o cortado) y el wamid, que lleva codificado
 * el telefono del cliente: sale sin ninguno de los dos, y sin la `persona` a la
 * que se escribia.
 */
export function leerError(json: unknown, token: string, persona?: string): { codigo: number | null; subcodigo: number | null; detalle: string } {
  const error = (json as { error?: ErrorGraph } | null)?.error;
  const entero = (valor: unknown) => (typeof valor === "number" && Number.isInteger(valor) ? valor : null);
  const partes = [
    typeof error?.message === "string" ? error.message : null,
    typeof error?.error_data?.details === "string" ? error.error_data.details : null,
    typeof error?.fbtrace_id === "string" ? `fbtrace ${error.fbtrace_id}` : null,
  ].filter((p): p is string => Boolean(p));
  const crudo = partes.join(" | ") || "respuesta sin detalle";
  const detalle = (persona ? crudo.replaceAll(persona, "[persona]") : crudo)
    .replaceAll(token, "[token]")
    .replace(/wamid\.[A-Za-z0-9+/=_-]+/g, "[wamid]")
    .replace(/EAA[A-Za-z0-9]{20,}/g, "[token]");
  return { codigo: entero(error?.code), subcodigo: entero(error?.error_subcode), detalle: detalle.slice(0, 500) };
}

/** `red` = no hubo respuesta: la peticion pudo haber llegado o no. */
export type RespuestaGraph = { status: number; json: unknown; red?: undefined } | { status: 0; json: null; red: string };

export interface PeticionGraph {
  metodo: "GET" | "POST" | "DELETE";
  /** Lo que va despues de la version, sin barra al principio. */
  ruta: string;
  cuerpo?: Record<string, unknown>;
}

/** Una llamada a Graph. La usan tambien Instagram y Messenger (lib/redes/graph.ts). */
export async function pedirAGraph(cliente: ClienteGraph, { metodo, ruta, cuerpo }: PeticionGraph): Promise<RespuestaGraph> {
  const hacerFetch = cliente.fetch ?? fetch;
  const url = `${cliente.baseUrl}/${cliente.version}/${ruta}`;
  try {
    const respuesta = await hacerFetch(url, {
      method: metodo,
      headers: {
        Authorization: `Bearer ${cliente.token}`,
        Accept: "application/json",
        ...(cuerpo ? { "Content-Type": "application/json" } : {}),
      },
      body: cuerpo ? JSON.stringify(cuerpo) : undefined,
      signal: AbortSignal.timeout(cliente.timeoutMs ?? TIMEOUT_POR_DEFECTO_MS),
      cache: "no-store",
    });
    let json: unknown = null;
    try {
      json = await respuesta.json();
    } catch {
      json = null;
    }
    return { status: respuesta.status, json };
  } catch (error) {
    const nombre = error instanceof Error ? error.name : "Error";
    return { status: 0, json: null, red: nombre === "TimeoutError" ? "tiempo de espera agotado" : "sin respuesta de la red" };
  }
}

function fallo(codigo: number | null, detalle: string, mensajeUsuario: string, sinConfirmar = false): ResultadoEnvioWhatsApp {
  return { ok: false, codigo, detalle, mensajeUsuario, sinConfirmar };
}

export async function enviarTextoWhatsApp(cliente: ClienteGraph, envio: EnvioTexto): Promise<ResultadoEnvioWhatsApp> {
  const texto = envio.texto.trim();
  if (!RE_PHONE_NUMBER_ID.test(envio.phoneNumberId)) {
    return fallo(null, "phone_number_id invalido", "El número del negocio no está bien configurado.");
  }
  const sinNumero = envio.waId === undefined;
  const persona = sinNumero ? envio.bsuid : envio.waId;
  if (!(sinNumero ? RE_BSUID : RE_WA_ID).test(persona)) {
    return fallo(null, "destinatario invalido", "Los datos de este cliente en WhatsApp no son válidos.");
  }
  if (texto.length === 0 || texto.length > TEXTO_MAXIMO_WHATSAPP) {
    return fallo(null, "texto fuera de rango", `El mensaje debe tener entre 1 y ${TEXTO_MAXIMO_WHATSAPP} caracteres.`);
  }

  const cuerpo: Record<string, unknown> = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    ...(sinNumero ? { recipient: persona } : { to: `+${persona}` }),
    type: "text",
    text: { preview_url: false, body: texto },
    biz_opaque_callback_data: envio.idPropio,
  };
  if (envio.respondeA && RE_WAMID.test(envio.respondeA)) {
    cuerpo.context = { message_id: envio.respondeA };
  }

  const r = await pedirAGraph(cliente, { metodo: "POST", ruta: `${envio.phoneNumberId}/messages`, cuerpo });

  // Sin respuesta o tiempo agotado: la peticion pudo haber llegado a Meta.
  if (r.red !== undefined) {
    return fallo(null, r.red, MENSAJE_SIN_CONFIRMAR, true);
  }

  if (r.status >= 200 && r.status < 300) {
    const wamid = (r.json as { messages?: Array<{ id?: unknown }> } | null)?.messages?.[0]?.id;
    if (typeof wamid === "string" && RE_WAMID.test(wamid)) {
      return { ok: true, wamid };
    }
    // Meta acepto el mensaje pero no devolvio un identificador que podamos
    // guardar: se confirma cuando llegue su primer estado.
    return fallo(null, `HTTP ${r.status}: respuesta sin identificador de mensaje usable`, MENSAJE_SIN_CONFIRMAR, true);
  }

  const { codigo, detalle } = leerError(r.json, cliente.token, persona);
  // Un 5xx puede llegar cuando Meta ya acepto el mensaje.
  if (r.status >= 500 && (codigo === null || CODIGOS_DE_FALLO_INTERNO.has(codigo))) {
    return fallo(codigo, `HTTP ${r.status}: ${detalle}`, MENSAJE_SIN_CONFIRMAR, true);
  }
  return fallo(codigo, `HTTP ${r.status}: ${detalle}`, codigo === null ? `Meta rechazó la solicitud (HTTP ${r.status}).` : mensajeParaUsuario(codigo));
}

/** Confirmacion de lectura del ultimo mensaje del cliente. Mejor esfuerzo. */
export async function marcarLeidoWhatsApp(
  cliente: ClienteGraph,
  datos: { phoneNumberId: string; wamid: string },
): Promise<{ ok: boolean; codigo: number | null; detalle: string | null }> {
  if (!RE_PHONE_NUMBER_ID.test(datos.phoneNumberId) || !RE_WAMID.test(datos.wamid)) {
    return { ok: false, codigo: null, detalle: "datos invalidos" };
  }
  const r = await pedirAGraph(cliente, {
    metodo: "POST",
    ruta: `${datos.phoneNumberId}/messages`,
    cuerpo: { messaging_product: "whatsapp", status: "read", message_id: datos.wamid },
  });
  if (r.red !== undefined) return { ok: false, codigo: null, detalle: r.red };
  if (r.status >= 200 && r.status < 300) return { ok: true, codigo: null, detalle: null };
  const { codigo, detalle } = leerError(r.json, cliente.token);
  return { ok: false, codigo, detalle: `HTTP ${r.status}: ${detalle}` };
}
