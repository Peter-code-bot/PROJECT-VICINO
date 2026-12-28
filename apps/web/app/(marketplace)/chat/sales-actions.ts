"use server";

import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { SESION_CERRADA } from "@/lib/auth/aviso-de-cierre";
import { confirmarAntesDe } from "@/lib/chat/plazo-de-confirmacion";
import { ventaSinConversacion } from "@/lib/chat/venta-sin-conversacion";
import { usuarioOInvitado } from "@/lib/session-auth";
import { createClient } from "@/lib/supabase/server";
import { CHAT_CERRADO, chatOperationsPageSchema, type ChatOperation, type OperationCursor } from "@/lib/chat/operations";
import { enforce, chatReadRateLimit } from "@/lib/rate-limit";
import { getChatSalesHistorySchema as inputSchema } from "@vicino/shared";

const SIN_CONSULTAR = "No se pudieron consultar las operaciones. Reintenta.";

interface VentasDelChat {
  items: ChatOperation[]; nextCursor: OperationCursor | null; error?: string;
  /** Ya no se pueden leer las ventas de este chat (la sesión cerrada, un bloqueo, una cuenta oculta): preguntar otra vez da lo mismo. */
  sinAcceso?: boolean;
  /** Con el chat cerrado (CHAT_CERRADO), la última venta: si quedó por confirmar, todavía se puede cancelar. */
  porCancelar?: ChatOperation | null;
}

export async function getChatOperations(input: z.input<typeof inputSchema>): Promise<VentasDelChat> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { items: [], nextCursor: null, error: "Datos de consulta inválidos." };
  try {
    const client = await createClient();
    const user = await usuarioOInvitado(client);
    if (!user) return { items: [], nextCursor: null, error: SESION_CERRADA, sinAcceso: true };
    const rate = await enforce(chatReadRateLimit, `chat-read:${user.id}`);
    if (!rate.ok) return { items: [], nextCursor: null, error: rate.error };
    const { data, error } = await client.rpc("get_chat_operations", {
      p_chat_id: parsed.data.chatId, p_cursor: parsed.data.cursor ?? undefined,
      p_limit: parsed.data.limit, p_ids: parsed.data.ids,
    });
    if (error?.code === "PT404") return await chatCerrado(client, parsed.data.chatId);
    if (error) return { items: [], nextCursor: null, error: SIN_CONSULTAR };
    const result = chatOperationsPageSchema.safeParse(data);
    if (!result.success) return { items: [], nextCursor: null, error: "No se pudo comprobar el estado de las operaciones. Reintenta." };
    return { ...result.data, items: await conPlazo(client, result.data.items) };
  } catch {
    return { items: [], nextCursor: null, error: "No se pudo conectar. Conservamos el chat; reintenta la consulta." };
  }
}

async function chatCerrado(client: Awaited<ReturnType<typeof createClient>>, chatId: string): Promise<VentasDelChat> {
  try {
    return { items: [], nextCursor: null, error: CHAT_CERRADO, sinAcceso: true, porCancelar: await ventaSinConversacion(client, chatId) };
  } catch (error) {
    // Sin saber si queda una por cancelar no se da por cerrado: el chat vuelve a preguntar.
    Sentry.captureException(error, { tags: { action: "getChatOperations", step: "chat_cerrado" } });
    return { items: [], nextCursor: null, error: SIN_CONSULTAR };
  }
}

/**
 * Hasta cuando hay para confirmar cada venta pendiente. get_chat_operations da la fecha de la
 * solicitud de compra, y el plazo corre desde que se propuso la venta. Una con Pago al recibir
 * vence por su pago y se queda sin plazo.
 */
async function conPlazo(client: Awaited<ReturnType<typeof createClient>>, items: ChatOperation[]): Promise<ChatOperation[]> {
  const pendientes = items.flatMap((op) => (op.saleId && ["accepted", "pending_confirmation"].includes(op.status) ? [op.saleId] : []));
  if (pendientes.length === 0) return items;
  const { data, error } = await client.from("sale_confirmations").select("id, created_at").in("id", pendientes).eq("modo_cobro", "directo");
  if (error) {
    // Sin el plazo, el chat sigue sirviendo.
    Sentry.captureException(error, { tags: { action: "getChatOperations", step: "plazo" } });
    return items;
  }
  const propuestas = new Map(data.map((venta) => [venta.id, venta.created_at]));
  return items.map((op) => {
    const propuestaAt = op.saleId && propuestas.get(op.saleId);
    return propuestaAt ? { ...op, confirmBy: confirmarAntesDe(propuestaAt) } : op;
  });
}
