import "server-only";

import * as Sentry from "@sentry/nextjs";
import { publicProfileName } from "@vicino/shared";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/types/database.types";
import { avisarALaOtraPersona, type AvisoDoble } from "./avisar-a-la-otra-persona";
import { hayBloqueoEntre } from "./bloqueo-entre";
import type { ContextoChat } from "./contexto";

export interface VentaCerrada {
  id: string;
  chat_id: string | null;
  product_id: string;
  buyer_id: string;
  seller_id: string;
  /** Quien la propuso: si la cierra esa persona la cancela, y si la cierra la otra la rechaza. */
  initiated_by: string;
  terms_snapshot: Json;
}

/** Como lo cuenta el aviso: con el nombre de quien cerro, sin el, y en sus palabras. */
const CIERRES = {
  cancelada: { titulo: "Venta cancelada", conNombre: "canceló la venta", sinNombre: "Cancelaron la venta", propio: "Cancelé la venta" },
  rechazada: { titulo: "Venta rechazada", conNombre: "rechazó la venta", sinNombre: "Rechazaron la venta", propio: "Rechacé la venta" },
  solicitud: {
    titulo: "Venta rechazada",
    conNombre: "rechazó tu solicitud de compra",
    sinNombre: "Rechazaron tu solicitud de compra",
    propio: "Rechacé tu solicitud de compra",
  },
} as const;

/**
 * Proponer y cancelar otra vez la misma venta en este rato es el mismo asunto: su aviso se junta con el que ya hay. El de
 * la propuesta sigue la misma regla en la base (notify_sale_confirmation_created); en el telefono, desde la tercera (send-push).
 */
const RATO_MS = 10 * 60_000;

/**
 * `ctx.userId` cerro la venta, y ya quedo guardado. No lanza: un aviso que falla no la reabre. Con el chat cerrado (un
 * bloqueo, o la otra cuenta suspendida) no sale nada, y la tarjeta no dice que se avisa; tampoco si no se puede saber.
 */
export async function avisarVentaCerrada(ctx: ContextoChat, venta: VentaCerrada): Promise<void> {
  const otra = ctx.userId === venta.buyer_id ? venta.seller_id : venta.buyer_id;
  try {
    const [bloqueo, suspendida] = await Promise.all([hayBloqueoEntre(venta.buyer_id, venta.seller_id), estaSuspendida(otra)]);
    if (bloqueo || suspendida) return;
  } catch (error) {
    Sentry.captureException(error, { tags: { action: "cancelSale", step: "aviso_bloqueo" } });
    return;
  }
  const cancelo = ctx.userId === venta.initiated_by;
  const [chatId, anterior] = await Promise.all([
    venta.chat_id ?? chatDeLosDos(ctx, otra),
    cancelo ? laMismaHaceUnRato(venta) : null,
  ]);
  await avisar(ctx, "cancelSale", cancelo ? "cancelada" : "rechazada", {
    otra,
    chatId,
    condiciones: venta.terms_snapshot,
    data: { sale_id: venta.id },
    anterior,
  });
}

/** El chat de la pareja, para una venta que no guardo el suyo. Null si no hay o no se puede saber: se avisa igual. */
async function chatDeLosDos({ supabase, userId }: ContextoChat, otra: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("chats")
    .select("id")
    .or(`and(comprador_id.eq.${userId},vendedor_id.eq.${otra}),and(comprador_id.eq.${otra},vendedor_id.eq.${userId})`)
    .maybeSingle();
  if (error) Sentry.captureException(error, { tags: { action: "cancelSale", step: "aviso_chat_de_los_dos" } });
  return data?.id ?? null;
}

/** La venta igual que esa persona ya habia propuesto y cancelado hace un rato. Null si no hay o no se puede saber. */
async function laMismaHaceUnRato(venta: VentaCerrada): Promise<string | null> {
  const { data, error } = await createAdminClient()
    .from("sale_confirmations")
    .select("id")
    .eq("buyer_id", venta.buyer_id)
    .eq("seller_id", venta.seller_id)
    .eq("product_id", venta.product_id)
    .eq("initiated_by", venta.initiated_by)
    .eq("cancelled_by", venta.initiated_by)
    .gt("created_at", new Date(Date.now() - RATO_MS).toISOString())
    .neq("id", venta.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) Sentry.captureException(error, { tags: { action: "cancelSale", step: "aviso_repetido" } });
  return data?.id ?? null;
}

/** El aviso de aquella cancelacion pasa a ser el de esta, arriba y sin leer. False si ya no esta: entonces toca avisar. */
async function ponerAlDia(anterior: string, otra: string, { tipo, ...aviso }: AvisoDoble["campana"]): Promise<boolean> {
  const { data, error } = await createAdminClient()
    .from("notifications")
    .update({ ...aviso, leida: false, created_at: new Date().toISOString() })
    .eq("user_id", otra)
    .eq("tipo", tipo)
    .eq("data->>sale_id", anterior)
    .select("id");
  if (error) Sentry.captureException(error, { tags: { action: "cancelSale", step: "aviso_repetido" } });
  return Boolean(data?.length);
}

/** Con el cliente de servicio: a quien trata con una cuenta suspendida, su perfil no le sale. Lanza si no se puede saber. */
async function estaSuspendida(id: string): Promise<boolean> {
  const { data, error } = await createAdminClient().from("profiles").select("is_hidden").eq("id", id).maybeSingle();
  if (error) throw error;
  return data?.is_hidden !== false;
}

/** `ctx.userId` rechazo la solicitud de compra de ese mensaje, y ya quedo guardado. No lanza. */
export async function avisarSolicitudRechazada(ctx: ContextoChat, mensajeId: string): Promise<void> {
  try {
    const { data: solicitud, error } = await ctx.supabase
      .from("messages")
      .select("autor_id, chat_id, intent_snapshot")
      .eq("id", mensajeId)
      .maybeSingle();
    if (error) throw error;
    if (!solicitud?.autor_id) return;
    await avisar(ctx, "respondPurchaseIntent", "solicitud", {
      otra: solicitud.autor_id,
      chatId: solicitud.chat_id,
      condiciones: solicitud.intent_snapshot,
      data: { message_id: mensajeId },
    });
  } catch (error) {
    Sentry.captureException(error, { tags: { action: "respondPurchaseIntent", step: "aviso_solicitud" } });
  }
}

async function avisar(
  ctx: ContextoChat,
  accion: string,
  cierre: keyof typeof CIERRES,
  { otra, chatId, condiciones, data, anterior = null }: {
    otra: string;
    chatId: string | null;
    condiciones: Json;
    data: Record<string, string>;
    /** La venta cuyo aviso se pone al dia en vez de sumar otro. */
    anterior?: string | null;
  },
): Promise<void> {
  const { titulo, conNombre, sinNombre, propio } = CIERRES[cierre];
  const publicacion = tituloDe(condiciones);
  const deCual = publicacion ? ` de "${publicacion}".` : ".";
  const nombre = await nombreDe(ctx);

  const campana = {
    tipo: "venta_cancelada",
    titulo,
    mensaje: `${nombre ? `${nombre} ${conNombre}` : sinNombre}${deCual}`,
    data: { ...data, chat_id: chatId },
  };

  // Lo que se junta no vuelve a escribirse en el chat ni a sonar: la tarjeta de la venta ya dice que se cancelo.
  if (anterior && (await ponerAlDia(anterior, otra, campana))) return;
  await avisarALaOtraPersona(ctx, { accion, otra, chatId, campana, texto: `${propio}${deCual}` });
}

/** Lo acordado guarda el titulo de ese momento; las ventas de antes no lo traen. */
function tituloDe(condiciones: Json): string | null {
  const titulo = condiciones && typeof condiciones === "object" && !Array.isArray(condiciones) ? condiciones.title : null;
  return typeof titulo === "string" && titulo ? titulo : null;
}

/** Con tienda, el nombre del negocio, como en el aviso de la venta por confirmar. "" si no se sabe. */
async function nombreDe({ supabase, userId }: ContextoChat): Promise<string> {
  try {
    const { data } = await supabase
      .from("profiles")
      .select("nombre, es_vendedor, seller_type, nombre_negocio")
      .eq("id", userId)
      .maybeSingle();
    return publicProfileName(data, "");
  } catch {
    return "";
  }
}
