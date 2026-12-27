import "server-only";

import * as Sentry from "@sentry/nextjs";
import { publicProfileName } from "@vicino/shared";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/types/database.types";
import { avisarALaOtraPersona } from "./avisar-a-la-otra-persona";
import { hayBloqueoEntre } from "./bloqueo-entre";
import type { ContextoChat } from "./contexto";

export interface VentaCerrada {
  id: string;
  chat_id: string | null;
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
  await avisar(ctx, "cancelSale", ctx.userId === venta.initiated_by ? "cancelada" : "rechazada", {
    otra,
    chatId: venta.chat_id,
    condiciones: venta.terms_snapshot,
    data: { sale_id: venta.id },
  });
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
  { otra, chatId, condiciones, data }: { otra: string; chatId: string | null; condiciones: Json; data: Record<string, string> },
): Promise<void> {
  const { titulo, conNombre, sinNombre, propio } = CIERRES[cierre];
  const publicacion = tituloDe(condiciones);
  const deCual = publicacion ? ` de "${publicacion}".` : ".";
  const nombre = await nombreDe(ctx);

  await avisarALaOtraPersona(ctx, {
    accion,
    otra,
    chatId,
    campana: {
      tipo: "venta_cancelada",
      titulo,
      mensaje: `${nombre ? `${nombre} ${conNombre}` : sinNombre}${deCual}`,
      data: { ...data, chat_id: chatId },
    },
    texto: `${propio}${deCual}`,
  });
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
