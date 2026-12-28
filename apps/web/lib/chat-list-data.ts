import "server-only";
import * as Sentry from "@sentry/nextjs";
import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { usuarioOInvitado } from "@/lib/session-auth";
import type { ContextoChat } from "@/lib/chat/contexto";
import { LIMITE_POR_RED } from "@/lib/chat/fila-externa";
import { listaDeChats, type PaginaDeChats } from "@/lib/chat/lista-core";
import { BANDEJA_META_ACTIVA } from "@/lib/redes/bandera";
import { comoLasOtras, conexionDe, type CanalDeMeta } from "@/lib/redes/conexiones";
import type { EstadoDeConexion, RedConectable } from "@/lib/redes/estados-de-conexion";
import { completarNombres } from "@/lib/redes/nombres";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";

/**
 * Sesion que quien llama YA resolvio. La pagina de /chat pasa por
 * auth.getUser() para decidir el redirect de invitados y tiene el cliente en
 * la mano: aceptarlos evita un segundo viaje a Auth por navegacion solo para
 * volver a obtener el mismo id.
 */
export type ChatListContext = ContextoChat;

/** Lo que /chat pinta de la cuenta con sesion: sus chats de VICINO y sus conversaciones de otras redes. */
export interface ListaDeChatsDeSesion {
  userId: string;
  value: PaginaDeChats & { userId: string; whatsapp: EnLista<WhatsAppChatItem>; redes: EnLista<RedChatItem> };
}

/**
 * La consulta de chats vive en lib/chat/lista-core.ts, que tambien corre en el
 * navegador (la lista de cada cuenta guardada). Las conversaciones de WhatsApp,
 * Instagram y Messenger se leen solo aqui, con la sesion de la cookie: son del
 * negocio con sesion y salen en la misma lista, con su etiqueta.
 *
 * `leidos` es el de listaDeChats: con el, solo el principio de los chats de VICINO.
 */
export async function getChatList(ctx?: ChatListContext, leidos?: number): Promise<ListaDeChatsDeSesion | null> {
  // Sin contexto (la ruta /api/session/chats, que no tiene a nadie delante)
  // la sesion se resuelve aqui, como siempre.
  const session = ctx ?? (await resolverSesion());
  if (!session) return null;
  // En paralelo. Un fallo de otra red no tumba la lista de VICINO.
  const [lista, whatsapp, redes] = await Promise.all([listaDeChats(session, leidos), getWhatsAppChats(session), getRedesChats(session)]);
  return { userId: lista.userId, value: { ...lista.value, whatsapp, redes } };
}

/** Lo que la lista de /chat necesita de cada conversacion de WhatsApp. */
export interface WhatsAppChatItem {
  id: string;
  /** null si el cliente escribe con su nombre de usuario y no ensena su numero. */
  wa_id: string | null;
  nombre_perfil: string | null;
  usuario_perfil: string | null;
  ultimo_mensaje_texto: string | null;
  ultimo_mensaje_at: string | null;
  no_leidos: number;
}

/** Lo que la lista de /chat necesita de cada conversacion de Instagram o Messenger. */
export interface RedChatItem {
  id: string;
  plataforma: string;
  nombre_perfil: string | null;
  usuario_perfil: string | null;
  /** null mientras no se sepa como se llama: ver lib/redes/nombres.ts. */
  perfil_consultado_at: string | null;
  ultimo_mensaje_texto: string | null;
  ultimo_mensaje_at: string | null;
  no_leidos: number;
}

/**
 * `null` cuando su bandeja esta apagada o el usuario no tiene una cuenta
 * conectada: la lista se pinta igual que siempre y no abre la suscripcion de
 * esa red. Un fallo al leer NO tumba la lista de chats (seria perder los
 * chats de VICINO por culpa de otra red): se reporta y se marca `error`.
 *
 * `porReconectar` son las redes que se cayeron y su tienda tiene que volver a conectar.
 * Una lista que quedo en la memoria del navegador desde antes no lo trae.
 */
export type EnLista<T> = { conversaciones: T[]; error: boolean; porReconectar?: RedConectable[] } | null;

const SE_VUELVEN_A_CONECTAR: ReadonlySet<EstadoDeConexion> = new Set<EstadoDeConexion>(["reconectar", "falta_permiso", "sin_meta"]);

/** Las que en «Mis redes» se arreglan con «Volver a conectar»: lo que se avisa aqui es lo que se ve alla. */
function porReconectar(canales: readonly CanalDeMeta[]): RedConectable[] {
  return canales.map(conexionDe).filter(({ estado }) => SE_VUELVEN_A_CONECTAR.has(estado)).map(({ red }) => red);
}

async function getWhatsAppChats({ supabase, userId }: ContextoChat): Promise<EnLista<WhatsAppChatItem>> {
  if (!BANDEJA_WHATSAPP_ACTIVA) return null;
  try {
    // La RLS ya limita ambas tablas al negocio con sesion; el filtro por
    // negocio_id es para que el plan use el indice, no por seguridad. Todas las
    // columnas: pedir por su nombre las de 20261227000700 fallaria en la base de antes.
    const recientes = () =>
      supabase
        .from("conversaciones_whatsapp")
        .select("*")
        .eq("negocio_id", userId)
        // Sin ningun mensaje esta la que su tienda borro.
        .not("ultimo_mensaje_at", "is", null)
        .order("ultimo_mensaje_at", { ascending: false, nullsFirst: false })
        .limit(LIMITE_POR_RED);
    const [canal, conversaciones] = await Promise.all([
      // «*» por lo mismo: `conexion` llega con la migracion 20261228000000.
      supabase.from("canales_whatsapp").select("*").eq("negocio_id", userId).maybeSingle(),
      recientes(),
    ]);
    if (canal.error || conversaciones.error) throw canal.error ?? conversaciones.error;
    if (!canal.data) return null;
    const vistas = await aLaVista(conversaciones.data ?? [], () => recientes().gt("no_leidos", 0).throwOnError());
    return {
      // La lista va al navegador: el identificador del cliente se queda aqui. Y la que se
      // junto con otra de la misma persona esta vacia: sus mensajes salen en la que quedo.
      conversaciones: vistas
        .filter((c) => !c.unida_a)
        .map((c) => ({
          id: c.id,
          wa_id: c.wa_id,
          nombre_perfil: c.nombre_perfil,
          usuario_perfil: c.usuario_perfil ?? null,
          ultimo_mensaje_texto: c.ultimo_mensaje_texto,
          ultimo_mensaje_at: c.ultimo_mensaje_at,
          no_leidos: c.no_leidos,
        })),
      error: false,
      porReconectar: porReconectar([comoLasOtras(canal.data)]),
    };
  } catch (error) {
    Sentry.captureException(error, { tags: { surface: "chat", query: "chat_list_whatsapp" } });
    return { conversaciones: [], error: true };
  }
}

/** Como getWhatsAppChats, con hasta dos cuentas por negocio: una de Instagram y una de Facebook. */
async function getRedesChats({ supabase, userId }: ContextoChat): Promise<EnLista<RedChatItem>> {
  if (!BANDEJA_META_ACTIVA) return null;
  try {
    const recientes = () =>
      supabase
        .from("conversaciones_meta")
        .select("id, plataforma, nombre_perfil, usuario_perfil, perfil_consultado_at, ultimo_mensaje_texto, ultimo_mensaje_at, no_leidos")
        .eq("negocio_id", userId)
        .not("ultimo_mensaje_at", "is", null)
        .order("ultimo_mensaje_at", { ascending: false, nullsFirst: false })
        .limit(LIMITE_POR_RED)
        .throwOnError();
    const [canales, conversaciones] = await Promise.all([
      supabase.from("canales_meta").select("*").eq("negocio_id", userId).throwOnError(),
      recientes(),
    ]);
    if (canales.data.length === 0) return null;
    const vistas = await aLaVista(conversaciones.data, () => recientes().gt("no_leidos", 0));
    if (vistas.some((c) => !c.perfil_consultado_at)) after(() => completarNombres({ supabase, userId }));
    return { conversaciones: vistas, error: false, porReconectar: porReconectar(canales.data) };
  } catch (error) {
    Sentry.captureException(error, { tags: { surface: "chat", query: "chat_list_redes" } });
    return { conversaciones: [], error: true };
  }
}

/**
 * Las que se ven de una red (LIMITE_POR_RED). Las que tienen algo sin leer se piden
 * aparte solo si las recientes llenaron el tope: si no, ya vinieron todas.
 */
async function aLaVista<T extends { id: string }>(recientes: T[], pedirSinLeer: () => PromiseLike<{ data: T[] }>): Promise<T[]> {
  if (recientes.length < LIMITE_POR_RED) return recientes;
  const { data: sinLeer } = await pedirSinLeer();
  const yaEstan = new Set(sinLeer.map((c) => c.id));
  return [...sinLeer, ...recientes.filter((c) => !yaEstan.has(c.id))].slice(0, LIMITE_POR_RED);
}

async function resolverSesion(): Promise<ChatListContext | null> {
  const supabase = await createClient();
  // Lanza si Auth no contesto: la ruta responde 503 y el cliente conserva la
  // lista; `null` queda solo para quien de verdad no tiene sesion (401).
  const user = await usuarioOInvitado(supabase);
  if (!user) return null;
  return { supabase, userId: user.id };
}
