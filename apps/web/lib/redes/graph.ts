/**
 * Lo que la bandeja le pide a Meta para Instagram y Messenger. Los dos van por la
 * pagina de Facebook del negocio (Instagram, por la que tiene vinculada) y con el
 * token de esa pagina, que se pide en cada uso con el del usuario del sistema. El
 * Instagram que conecto el vendedor es la excepcion: no tiene pagina.
 *
 * Fuentes (plataforma de Messenger, Graph v27.0, consultadas el 22-dic-2026):
 *   - enviar: POST /{pagina}/messages con recipient.id y message.text; Messenger
 *     pide ademas messaging_type. Responde {recipient_id, message_id}.
 *   - visto: el mismo endpoint, sender_action "mark_seen" y nada mas.
 *   - nombre: GET /{persona}?fields=…; en Messenger pide un permiso aparte y puede
 *     venir vacio.
 *   - avisos: POST y DELETE /{pagina}/subscribed_apps. Los de Instagram se eligen en
 *     el panel de la app, no aqui. Con GET dice que apps los reciben, y cuales; el id de
 *     cada una es el de la app (docs/graph-api/reference/application, 23-dic-2026).
 *
 * En el Messenger que conecto el vendedor es igual, con su llave en lugar del token del
 * usuario del sistema, menos al quitar los avisos: ahi Meta pide el token de la app, y
 * contesta aparte por los de mensajes, messaging_success (docs/graph-api/reference/page/
 * subscribed_apps, 23-dic-2026). A su Instagram se le habla directo, con esa llave y el id de la
 * cuenta donde iria el de la pagina (documentation/instagram-platform/
 * instagram-api-with-unified-login/{authentication,migration}, 23-dic-2026):
 *   - avisos: POST y DELETE /{cuenta}/subscribed_apps, y ahi si se eligen los de Instagram
 *     (documentation/instagram-platform/webhooks/setup y webhooks/fields).
 *   - enviar y las conversaciones: /{cuenta}/messages y /{cuenta}/conversations. Estas dos y quitar
 *     los avisos, en documentation/instagram-platform/instagram-api-with-instagram-login/
 *     migration-guide, donde dice Unified Login (26-dic-2026).
 *   - el visto y el nombre de quien escribe: SIN DOCUMENTAR con esta llave; se deducen de los de
 *     siempre. Ni esto ni lo de arriba se ha probado con una cuenta real.
 *
 * Del WhatsApp de una tienda aqui van solo sus avisos, tambien con su llave: enviar esta en
 * lib/whatsapp/graph.ts. Son de su cuenta de WhatsApp entera, no de un numero, y cuales llegan
 * se elige en el panel de la app (documentation/business-messaging/whatsapp/reference/
 * whatsapp-business-account/subscribed-apps-api y embedded-signup/
 * onboarding-business-app-users, 24-dic-2026).
 *
 * Solo servidor: recibe el token como parametro y nunca lo registra.
 */
import "server-only";

import { leerError, pedirAGraph, type ClienteDeTienda, type ClienteGraph, type PeticionGraph } from "@/lib/whatsapp/graph";
import { CODIGO_LLAVE_EN_DUDA, MENSAJE_SIN_CONFIRMAR } from "@/lib/whatsapp/presentacion";
import { SIN_PERMISO, motivoDeMeta, numeroQueExplica } from "./clasificar";
import { Llave } from "./cofre";
import { codigoPorElTexto, mensajeParaUsuarioDeRed, type Red } from "./presentacion";

export interface FalloDeMeta {
  ok: false;
  /** El de Meta que mejor explica el fallo (el subcodigo si se conoce) o uno propio; null si no contesto. */
  codigo: number | null;
  detalle: string;
  /** El estado HTTP: 0 si no hubo respuesta. Falta si Meta contesto bien y lo que falla es otra cosa. */
  status?: number;
}

export type ResultadoEnvioDeRed =
  | { ok: true; mid: string }
  | (FalloDeMeta & {
      mensajeUsuario: string;
      /** No se sabe si salio: el mensaje se queda 'pendiente', porque repetirlo podria duplicarlo. */
      sinConfirmar: boolean;
    });

export interface DestinoDeRed {
  red: Red;
  /** El de la cuenta en un Instagram sin pagina: la base guarda ahi el mismo. */
  paginaId: string;
  contactoId: string;
}

export interface PaginaDeFacebook {
  nombre: string | null;
  /** El Instagram profesional vinculado a la pagina. */
  instagram: { id: string; usuario: string | null } | null;
}

const RE_ID = /^[0-9]{5,32}$/;
const RE_MID = /^[!-~]{5,512}$/;

/** El `platform_type` de un numero que funciona con la API de Meta. Es el unico valor que publica. */
export const EN_LA_NUBE = "CLOUD_API";

/** Los avisos de Messenger que usa la bandeja. */
const AVISOS_DE_PAGINA = "messages,message_echoes,message_deliveries,message_reads,message_edits,messaging_postbacks";
/** Los de un Instagram sin pagina. Las ediciones no salen entre los que se pueden pedir. */
const AVISOS_DE_INSTAGRAM = "messages,messaging_postbacks,messaging_seen";

type Respuesta = { ok: true; json: Record<string, unknown> } | (FalloDeMeta & { status: number });

/**
 * `red`: de cual es la cuenta de la que se habla, donde Meta explica el rechazo de una tienda con
 * palabras. `contactoId`, si Meta lo repite en su error, no sale en el detalle: identifica a una persona.
 */
async function pedir(cliente: ClienteGraph, peticion: PeticionGraph, { red, contactoId }: { red?: Red; contactoId?: string } = {}): Promise<Respuesta> {
  const r = await pedirAGraph(cliente, peticion);
  if (r.red !== undefined) return { ok: false, status: 0, codigo: null, detalle: r.red };
  if (r.status >= 200 && r.status < 300) return { ok: true, json: (r.json ?? {}) as Record<string, unknown> };
  const { codigo, subcodigo, detalle } = leerError(r.json, cliente.token);
  const propio = r.conexion ?? (cliente.tienda && red ? codigoPorElTexto(red, detalle, subcodigo) : null);
  return {
    ok: false,
    status: r.status,
    codigo: propio ?? numeroQueExplica(codigo, subcodigo),
    detalle: `HTTP ${r.status}: ${contactoId ? detalle.replaceAll(contactoId, "[persona]") : detalle}`,
  };
}

const invalido = (que: string): FalloDeMeta => ({ ok: false, codigo: null, detalle: `${que} invalido` });
const texto = (valor: unknown): string | null => (typeof valor === "string" && valor.trim() ? valor.trim() : null);

/** El de la pagina de una tienda va tan guardado como su llave. */
const comoPagina = (cliente: ClienteGraph, token: string): ClienteGraph =>
  cliente.tienda ? { ...cliente, token: new Llave(token) } : { ...cliente, token };

/** Cambia el token del sistema por el de la pagina: con ese se escribe y se leen los nombres. */
export async function clienteDePagina(cliente: ClienteGraph, paginaId: string): Promise<{ ok: true; cliente: ClienteGraph } | FalloDeMeta> {
  if (!RE_ID.test(paginaId)) return invalido("id de pagina");
  const r = await pedir(cliente, { metodo: "GET", ruta: `${paginaId}?fields=access_token` });
  if (!r.ok) return r;
  const token = texto(r.json.access_token);
  if (!token) return { ok: false, codigo: SIN_PERMISO, detalle: "Meta no dio el token de la pagina: falta asignarla al usuario del sistema" };
  return { ok: true, cliente: comoPagina(cliente, token) };
}

/** Con que se le habla a una cuenta: con el token de su pagina o, si no tiene, con la llave de la tienda. */
export const clienteDeCuenta = async (
  cliente: ClienteGraph,
  { red, paginaId }: Pick<DestinoDeRed, "red" | "paginaId">,
): ReturnType<typeof clienteDePagina> => (cliente.tienda && red === "instagram" ? { ok: true, cliente } : clienteDePagina(cliente, paginaId));

/**
 * Para lo que Meta no dice que admita con la llave de una tienda, o falta ver con una cuenta real: que
 * ahi la rechace no basta para darla por perdida. Si ya no vale, se sabe al contestar.
 */
const sinPerderla = (cliente: ClienteDeTienda): ClienteDeTienda => ({
  ...cliente,
  tienda: { ...cliente.tienda, rechazada: async () => CODIGO_LLAVE_EN_DUDA },
});

/** El visto y el nombre de quien escribe. En un Instagram sin pagina, la documentacion no los da con esa llave. */
const alMargen = (cliente: ClienteGraph, red: Red): ClienteGraph => (cliente.tienda && red === "instagram" ? sinPerderla(cliente) : cliente);

/** Por donde salen los mensajes y el visto. En un Instagram sin pagina va ahi el id de la cuenta; del visto, Meta no lo dice. */
const rutaDeMensajes = (paginaId: string): string => `${paginaId}/messages`;

export async function enviarTextoDeRed(
  pagina: ClienteGraph,
  { red, paginaId, contactoId, texto: mensaje }: DestinoDeRed & { texto: string },
): Promise<ResultadoEnvioDeRed> {
  const fallo = (f: FalloDeMeta, sinConfirmar: boolean): ResultadoEnvioDeRed => ({
    ok: false,
    codigo: f.codigo,
    detalle: f.detalle,
    mensajeUsuario: sinConfirmar ? MENSAJE_SIN_CONFIRMAR : mensajeParaUsuarioDeRed(red, f.codigo),
    sinConfirmar,
  });
  if (!RE_ID.test(paginaId) || !RE_ID.test(contactoId)) return fallo(invalido("destino"), false);

  const cuerpo = {
    recipient: { id: contactoId },
    ...(red === "messenger" ? { messaging_type: "RESPONSE" } : {}),
    message: { text: mensaje },
  };
  const r = await pedir(pagina, { metodo: "POST", ruta: rutaDeMensajes(paginaId), cuerpo }, { red, contactoId });
  if (!r.ok) {
    // Sin respuesta, o un 5xx que no explica el rechazo: pudo haber salido.
    const sinExplicar = r.codigo === null || motivoDeMeta(r.codigo) === "temporal";
    return fallo(r, r.status === 0 || (r.status >= 500 && sinExplicar));
  }
  const mid = r.json.message_id;
  if (typeof mid === "string" && RE_MID.test(mid)) return { ok: true, mid };
  return fallo({ ok: false, codigo: null, detalle: "Meta acepto el mensaje sin dar un identificador usable" }, true);
}

/** El «visto» para la persona. Mejor esfuerzo. */
export async function marcarVistoEnRed(pagina: ClienteGraph, { red, paginaId, contactoId }: DestinoDeRed): Promise<{ ok: true } | FalloDeMeta> {
  if (!RE_ID.test(paginaId) || !RE_ID.test(contactoId)) return invalido("destino");
  const cuerpo = { recipient: { id: contactoId }, sender_action: "mark_seen" };
  const r = await pedir(alMargen(pagina, red), { metodo: "POST", ruta: rutaDeMensajes(paginaId), cuerpo }, { red, contactoId });
  return r.ok ? { ok: true } : r;
}

export async function leerPerfilDeRed(
  pagina: ClienteGraph,
  { red, contactoId }: DestinoDeRed,
): Promise<{ ok: true; nombre: string | null; usuario: string | null } | FalloDeMeta> {
  if (!RE_ID.test(contactoId)) return invalido("contacto");
  const campos = red === "instagram" ? "name,username" : "first_name,last_name";
  const r = await pedir(alMargen(pagina, red), { metodo: "GET", ruta: `${contactoId}?fields=${campos}` }, { red, contactoId });
  if (!r.ok) return r;
  const { name, username, first_name, last_name } = r.json;
  const nombre = red === "instagram" ? texto(name) : [texto(first_name), texto(last_name)].filter(Boolean).join(" ") || null;
  return { ok: true, nombre, usuario: red === "instagram" ? texto(username) : null };
}

/** Lo que hace falta para conectar una pagina: su token, su nombre y su Instagram. */
export async function leerPagina(
  cliente: ClienteGraph,
  paginaId: string,
): Promise<{ ok: true; cliente: ClienteGraph; pagina: PaginaDeFacebook } | FalloDeMeta> {
  if (!RE_ID.test(paginaId)) return invalido("id de pagina");
  const r = await pedir(cliente, { metodo: "GET", ruta: `${paginaId}?fields=name,access_token,instagram_business_account` });
  if (!r.ok) return r;
  const token = texto(r.json.access_token);
  if (!token) return { ok: false, codigo: SIN_PERMISO, detalle: "Meta no dio el token de la pagina: falta asignarla al usuario del sistema" };

  const suCliente = comoPagina(cliente, token);
  const nombre = texto(r.json.name);
  const id = (r.json.instagram_business_account as { id?: unknown } | undefined)?.id;
  if (typeof id !== "string" || !RE_ID.test(id)) return { ok: true, cliente: suCliente, pagina: { nombre, instagram: null } };
  // El usuario solo sirve para reconocer la cuenta en la lista del admin.
  const cuenta = await pedir(suCliente, { metodo: "GET", ruta: `${id}?fields=username` });
  return { ok: true, cliente: suCliente, pagina: { nombre, instagram: { id, usuario: cuenta.ok ? texto(cuenta.json.username) : null } } };
}

/** Un 200 con success:false no es un si. */
async function cambiarSuscripcion(
  pagina: ClienteGraph,
  paginaId: string,
  peticion: Omit<PeticionGraph, "ruta">,
  red?: Red,
): Promise<{ ok: true } | FalloDeMeta> {
  if (!RE_ID.test(paginaId)) return invalido("id de pagina");
  const r = await pedir(pagina, { ...peticion, ruta: `${paginaId}/subscribed_apps` }, { red });
  if (!r.ok) return r;
  const losDeMensajes = !pagina.tienda || r.json.messaging_success !== false;
  if (r.json.success === true && losDeMensajes) return { ok: true };
  return { ok: false, codigo: null, detalle: "Meta no confirmo el cambio de avisos de la pagina" };
}

export const suscribirPagina = (pagina: ClienteGraph, paginaId: string): Promise<{ ok: true } | FalloDeMeta> =>
  cambiarSuscripcion(pagina, paginaId, { metodo: "POST", cuerpo: { subscribed_fields: AVISOS_DE_PAGINA } });

export const quitarSuscripcion = (pagina: ClienteGraph, paginaId: string): Promise<{ ok: true } | FalloDeMeta> =>
  cambiarSuscripcion(pagina, paginaId, { metodo: "DELETE" });

/** Los avisos de un Instagram sin pagina, con la llave de la tienda. */
export const suscribirInstagram = (cliente: ClienteDeTienda, cuentaId: string): Promise<{ ok: true } | FalloDeMeta> =>
  cambiarSuscripcion(cliente, cuentaId, { metodo: "POST", cuerpo: { subscribed_fields: AVISOS_DE_INSTAGRAM } }, "instagram");

/** Quitarlos, en la misma direccion. Su tienda la esta soltando: ya no hay llave que dar por perdida. */
export const quitarAvisosDeInstagram = (cliente: ClienteDeTienda, cuentaId: string): Promise<{ ok: true } | FalloDeMeta> =>
  cambiarSuscripcion(sinPerderla(cliente), cuentaId, { metodo: "DELETE" }, "instagram");

/** Los de una cuenta de WhatsApp. No se dice cuales: ahi no se eligen. */
export const suscribirWhatsApp = (cliente: ClienteDeTienda, cuentaId: string): Promise<{ ok: true } | FalloDeMeta> =>
  cambiarSuscripcion(cliente, cuentaId, { metodo: "POST" });

/** Quitarlos, de todos los numeros de esa cuenta. Su tienda la esta soltando: ya no hay llave que dar por perdida. */
export const quitarAvisosDeWhatsApp = (cliente: ClienteDeTienda, cuentaId: string): Promise<{ ok: true } | FalloDeMeta> =>
  cambiarSuscripcion(sinPerderla(cliente), cuentaId, { metodo: "DELETE" });

/**
 * Si ese Instagram deja leer sus mensajes: se le pide una conversacion, y lo que conteste se tira.
 * Solo cuenta como si que venga la lista, aunque este vacia. La direccion es la que Meta da para
 * esta llave; `platform` es de la lista que se pide con el token de una pagina
 * (docs/messenger-platform/instagram/features/conversation) y aqui esta SIN DOCUMENTAR.
 */
export async function dejaLeerSusMensajes(cliente: ClienteDeTienda, cuentaId: string): Promise<{ ok: true } | FalloDeMeta> {
  if (!RE_ID.test(cuentaId)) return invalido("id de cuenta");
  const ruta = `${cuentaId}/conversations?platform=instagram&fields=id&limit=1`;
  const r = await pedir(sinPerderla(cliente), { metodo: "GET", ruta }, { red: "instagram" });
  if (!r.ok) return r;
  return Array.isArray(r.json.data) ? { ok: true } : { ok: false, codigo: null, detalle: "Meta no contesto con una lista de conversaciones" };
}

/** Las apps que reciben los avisos de una pagina, o de una cuenta de WhatsApp. */
async function appsConSusAvisos<T>(cliente: ClienteGraph, ruta: string): Promise<{ ok: true; apps: Array<T | null> } | FalloDeMeta> {
  const r = await pedir(cliente, { metodo: "GET", ruta });
  if (!r.ok) return r;
  if (!Array.isArray(r.json.data)) return { ok: false, codigo: null, detalle: "Meta no contesto con una lista de apps" };
  return { ok: true, apps: r.json.data as Array<T | null> };
}

/** Si `app` recibe de esa pagina todos los avisos que usa la bandeja. La pagina puede tener otras apps. */
export async function estanSusAvisos(pagina: ClienteGraph, paginaId: string, app: string): Promise<{ ok: true; todos: boolean } | FalloDeMeta> {
  if (!RE_ID.test(paginaId)) return invalido("id de pagina");
  const r = await appsConSusAvisos<{ id?: unknown; subscribed_fields?: unknown }>(pagina, `${paginaId}/subscribed_apps?limit=100`);
  if (!r.ok) return r;
  const suyos = r.apps.find((una) => una?.id === app)?.subscribed_fields;
  return { ok: true, todos: Array.isArray(suyos) && AVISOS_DE_PAGINA.split(",").every((aviso) => suyos.includes(aviso)) };
}

/** Lo mismo de una cuenta de WhatsApp: basta con que salga `app`, porque no dice cuales recibe. */
export async function estanSusAvisosDeWhatsApp(cliente: ClienteGraph, cuentaId: string, app: string): Promise<{ ok: true; todos: boolean } | FalloDeMeta> {
  if (!RE_ID.test(cuentaId)) return invalido("id de cuenta");
  const r = await appsConSusAvisos<{ whatsapp_business_api_data?: { id?: unknown } | null }>(cliente, `${cuentaId}/subscribed_apps`);
  return r.ok ? { ok: true, todos: r.apps.some((una) => una?.whatsapp_business_api_data?.id === app) } : r;
}

/**
 * Si ese numero sigue funcionando con la API: su tienda lo puede desconectar desde su telefono, y Meta
 * lo corta si pasa unas dos semanas sin abrir ahi la app. Meta no publica que contesta entonces: si es un
 * error, sale como cualquier otro.
 */
export async function sigueEnLaNube(cliente: ClienteGraph, numeroId: string): Promise<{ ok: true; sigue: boolean } | FalloDeMeta> {
  if (!RE_ID.test(numeroId)) return invalido("id de numero");
  const r = await pedir(cliente, { metodo: "GET", ruta: `${numeroId}?fields=platform_type` });
  if (!r.ok) return r;
  const donde = texto(r.json.platform_type);
  return donde === null ? { ok: false, codigo: null, detalle: "Meta no dijo por donde funciona el numero" } : { ok: true, sigue: donde === EN_LA_NUBE };
}
