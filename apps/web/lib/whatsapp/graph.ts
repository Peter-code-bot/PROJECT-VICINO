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

import type { Llave } from "@/lib/redes/cofre";
import type { DireccionDeGraph } from "./config";
import { CODIGO_LLAVE_EN_DUDA, MENSAJE_SIN_CONFIRMAR, TEXTO_MAXIMO_WHATSAPP, mensajeParaUsuario } from "./presentacion";

export { TEXTO_MAXIMO_WHATSAPP, mensajeParaUsuario };

interface OpcionesDeGraph extends DireccionDeGraph {
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** Con el token de VICINO: las cuentas que conecto el equipo. */
interface ClienteDeVicino extends OpcionesDeGraph {
  token: string;
  tienda?: undefined;
}

/** Con la llave de una tienda, que no va nunca sin su prueba. Lo arma lib/redes/llave-de-canal.ts. */
export interface ClienteDeTienda extends OpcionesDeGraph {
  token: Llave;
  tienda: {
    /** El appsecret_proof de una llave. El token de su pagina es otra, y lleva el suyo. */
    prueba: (llave: Llave) => string;
    /** Meta la rechazo dos veces seguidas: lo anota y dice con que codigo propio contarlo. */
    rechazada: () => Promise<number>;
  };
}

export type ClienteGraph = ClienteDeVicino | ClienteDeTienda;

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

/** Lo mas corto que se reconoce de una llave cortada. */
const TROZO_DE_LLAVE = 10;

/** El texto sin la llave de una tienda: ni entera ni cortada por donde sea. */
function sinLaLlave(texto: string, llave: string): string {
  let limpio = "";
  for (let i = 0; i < texto.length; ) {
    let fin = i;
    while (fin < texto.length && llave.includes(texto.slice(i, fin + 1))) fin++;
    const esTrozo = fin - i >= TROZO_DE_LLAVE;
    limpio += esTrozo ? "[token]" : texto.charAt(i);
    i = esTrozo ? fin : i + 1;
  }
  return limpio;
}

/**
 * El detalle va a Sentry y a la base. Meta puede repetir en su texto el token
 * («Malformed access token …», entero o cortado) y el wamid, que lleva codificado
 * el telefono del cliente: sale sin ninguno de los dos, y sin la `persona` a la
 * que se escribia.
 */
export function leerError(
  json: unknown,
  token: string | Llave,
  persona?: string,
): { codigo: number | null; subcodigo: number | null; detalle: string } {
  const error = (json as { error?: ErrorGraph } | null)?.error;
  const entero = (valor: unknown) => (typeof valor === "number" && Number.isInteger(valor) ? valor : null);
  const partes = [
    typeof error?.message === "string" ? error.message : null,
    typeof error?.error_data?.details === "string" ? error.error_data.details : null,
    typeof error?.fbtrace_id === "string" ? `fbtrace ${error.fbtrace_id}` : null,
  ].filter((p): p is string => Boolean(p));
  const crudo = partes.join(" | ") || "respuesta sin detalle";
  const sinPersona = persona ? crudo.replaceAll(persona, "[persona]") : crudo;
  const detalle = (typeof token === "string" ? sinPersona.replaceAll(token, "[token]") : sinLaLlave(sinPersona, token.revelar()))
    .replace(/wamid\.[A-Za-z0-9+/=_-]+/g, "[wamid]")
    .replace(/EAA[A-Za-z0-9]{20,}/g, "[token]");
  return { codigo: entero(error?.code), subcodigo: entero(error?.error_subcode), detalle: detalle.slice(0, 500) };
}

/**
 * `red` = no hubo respuesta: la peticion pudo haber llegado o no.
 * `conexion` = Meta no acepto la llave de la tienda: el codigo propio que manda sobre el suyo.
 */
export type RespuestaGraph = { status: number; json: unknown; red?: undefined; conexion?: number } | { status: 0; json: null; red: string };

export interface PeticionGraph {
  metodo: "GET" | "POST" | "DELETE";
  /** Lo que va despues de la version, sin barra al principio. */
  ruta: string;
  cuerpo?: Record<string, unknown>;
}

/** Una llamada a Graph. La usan tambien Instagram y Messenger (lib/redes/graph.ts). */
export function pedirAGraph(cliente: ClienteGraph, peticion: PeticionGraph): Promise<RespuestaGraph> {
  return cliente.tienda ? pedirConSuLlave(cliente, peticion) : llamar(cliente, peticion);
}

const llaveRechazada = (r: RespuestaGraph): boolean =>
  r.red === undefined && r.status >= 400 && (r.json as { error?: ErrorGraph } | null)?.error?.code === 190;

/**
 * Una llave perdida obliga al vendedor a conectar otra vez: un 190 suelto se vuelve a
 * preguntar y solo cuentan dos seguidos. Con un 4xx no salio nada y se puede repetir; con
 * un 5xx o sin respuesta quiza si, asi que eso ni se repite ni dice nada de la llave.
 */
async function pedirConSuLlave(cliente: ClienteDeTienda, peticion: PeticionGraph): Promise<RespuestaGraph> {
  const primera = await llamar(cliente, peticion);
  const r = llaveRechazada(primera) && primera.status < 500 ? await llamar(cliente, peticion) : primera;
  if (r.red !== undefined || !llaveRechazada(r)) return r;
  return { ...r, conexion: r.status < 500 ? await cliente.tienda.rechazada() : CODIGO_LLAVE_EN_DUDA };
}

async function llamar(cliente: ClienteGraph, { metodo, ruta, cuerpo }: PeticionGraph): Promise<RespuestaGraph> {
  const hacerFetch = cliente.fetch ?? fetch;
  // La llave va en la cabecera y nunca en la direccion, que se guarda en mas sitios. Su prueba si.
  const prueba = cliente.tienda ? `${ruta.includes("?") ? "&" : "?"}appsecret_proof=${cliente.tienda.prueba(cliente.token)}` : "";
  const url = `${cliente.baseUrl}/${cliente.version}/${ruta}${prueba}`;
  try {
    const respuesta = await hacerFetch(url, {
      method: metodo,
      headers: {
        Authorization: `Bearer ${cliente.tienda ? cliente.token.revelar() : cliente.token}`,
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

  const { codigo: deMeta, detalle } = leerError(r.json, cliente.token, persona);
  const codigo = r.conexion ?? deMeta;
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
  return { ok: false, codigo: r.conexion ?? codigo, detalle: `HTTP ${r.status}: ${detalle}` };
}
