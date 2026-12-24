/**
 * Lo que la bandeja le pide a Meta para Instagram y Messenger. Los dos van por la
 * pagina de Facebook del negocio (Instagram, por la que tiene vinculada) y con el
 * token de esa pagina, que se pide en cada uso con el del usuario del sistema.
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
 * En una cuenta que conecto el vendedor es igual, con su llave en lugar del token del
 * usuario del sistema.
 *
 * Solo servidor: recibe el token como parametro y nunca lo registra.
 */
import "server-only";

import { leerError, pedirAGraph, type ClienteGraph, type PeticionGraph } from "@/lib/whatsapp/graph";
import { MENSAJE_SIN_CONFIRMAR } from "@/lib/whatsapp/presentacion";
import { Llave } from "./cofre";
import { mensajeParaUsuarioDeRed, motivoDeMeta, type Red } from "./presentacion";

export interface FalloDeMeta {
  ok: false;
  /** El de Meta que mejor explica el fallo (el subcodigo si se conoce) o uno propio; null si no contesto. */
  codigo: number | null;
  detalle: string;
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

/** Los avisos de Messenger que usa la bandeja. */
const AVISOS_DE_PAGINA = "messages,message_echoes,message_deliveries,message_reads,message_edits,messaging_postbacks";

type Respuesta = { ok: true; json: Record<string, unknown> } | (FalloDeMeta & { status: number });

/** `contactoId`, si Meta lo repite en su error, no sale en el detalle: identifica a una persona. */
async function pedir(cliente: ClienteGraph, peticion: PeticionGraph, contactoId?: string): Promise<Respuesta> {
  const r = await pedirAGraph(cliente, peticion);
  if (r.red !== undefined) return { ok: false, status: 0, codigo: null, detalle: r.red };
  if (r.status >= 200 && r.status < 300) return { ok: true, json: (r.json ?? {}) as Record<string, unknown> };
  const { codigo, subcodigo, detalle } = leerError(r.json, cliente.token);
  return {
    ok: false,
    status: r.status,
    codigo: r.conexion ?? (subcodigo !== null && motivoDeMeta(subcodigo) !== "otro" ? subcodigo : codigo),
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
  if (!token) return { ok: false, codigo: 10, detalle: "Meta no dio el token de la pagina: falta asignarla al usuario del sistema" };
  return { ok: true, cliente: comoPagina(cliente, token) };
}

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
  const r = await pedir(pagina, { metodo: "POST", ruta: `${paginaId}/messages`, cuerpo }, contactoId);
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
export async function marcarVistoEnRed(pagina: ClienteGraph, { paginaId, contactoId }: DestinoDeRed): Promise<{ ok: true } | FalloDeMeta> {
  if (!RE_ID.test(paginaId) || !RE_ID.test(contactoId)) return invalido("destino");
  const cuerpo = { recipient: { id: contactoId }, sender_action: "mark_seen" };
  const r = await pedir(pagina, { metodo: "POST", ruta: `${paginaId}/messages`, cuerpo }, contactoId);
  return r.ok ? { ok: true } : r;
}

export async function leerPerfilDeRed(
  pagina: ClienteGraph,
  { red, contactoId }: DestinoDeRed,
): Promise<{ ok: true; nombre: string | null; usuario: string | null } | FalloDeMeta> {
  if (!RE_ID.test(contactoId)) return invalido("contacto");
  const campos = red === "instagram" ? "name,username" : "first_name,last_name";
  const r = await pedir(pagina, { metodo: "GET", ruta: `${contactoId}?fields=${campos}` }, contactoId);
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
  if (!token) return { ok: false, codigo: 10, detalle: "Meta no dio el token de la pagina: falta asignarla al usuario del sistema" };

  const suCliente = comoPagina(cliente, token);
  const nombre = texto(r.json.name);
  const id = (r.json.instagram_business_account as { id?: unknown } | undefined)?.id;
  if (typeof id !== "string" || !RE_ID.test(id)) return { ok: true, cliente: suCliente, pagina: { nombre, instagram: null } };
  // El usuario solo sirve para reconocer la cuenta en la lista del admin.
  const cuenta = await pedir(suCliente, { metodo: "GET", ruta: `${id}?fields=username` });
  return { ok: true, cliente: suCliente, pagina: { nombre, instagram: { id, usuario: cuenta.ok ? texto(cuenta.json.username) : null } } };
}

/** Un 200 con success:false no es un si. */
async function cambiarSuscripcion(pagina: ClienteGraph, paginaId: string, peticion: Omit<PeticionGraph, "ruta">): Promise<{ ok: true } | FalloDeMeta> {
  if (!RE_ID.test(paginaId)) return invalido("id de pagina");
  const r = await pedir(pagina, { ...peticion, ruta: `${paginaId}/subscribed_apps` });
  if (!r.ok) return r;
  return r.json.success === true ? { ok: true } : { ok: false, codigo: null, detalle: "Meta no confirmo el cambio de avisos de la pagina" };
}

export const suscribirPagina = (pagina: ClienteGraph, paginaId: string): Promise<{ ok: true } | FalloDeMeta> =>
  cambiarSuscripcion(pagina, paginaId, { metodo: "POST", cuerpo: { subscribed_fields: AVISOS_DE_PAGINA } });

export const quitarSuscripcion = (pagina: ClienteGraph, paginaId: string): Promise<{ ok: true } | FalloDeMeta> =>
  cambiarSuscripcion(pagina, paginaId, { metodo: "DELETE" });

/** Si `app` recibe de esa pagina todos los avisos que usa la bandeja. La pagina puede tener otras apps. */
export async function estanSusAvisos(pagina: ClienteGraph, paginaId: string, app: string): Promise<{ ok: true; todos: boolean } | FalloDeMeta> {
  if (!RE_ID.test(paginaId)) return invalido("id de pagina");
  const r = await pedir(pagina, { metodo: "GET", ruta: `${paginaId}/subscribed_apps?limit=100` });
  if (!r.ok) return r;
  const apps = Array.isArray(r.json.data) ? (r.json.data as Array<{ id?: unknown; subscribed_fields?: unknown } | null>) : [];
  const suyos = apps.find((una) => una?.id === app)?.subscribed_fields;
  return { ok: true, todos: Array.isArray(suyos) && AVISOS_DE_PAGINA.split(",").every((aviso) => suyos.includes(aviso)) };
}
