import * as Sentry from "@sentry/nextjs";
import { chatAttachmentSchema } from "@vicino/shared";
import { z } from "zod";
import { bandejaUnificadaActiva } from "@/lib/chat/bandeja-unificada";
import type { ContextoChat } from "@/lib/chat/contexto";
import { identidadBearer, tokenBearer } from "@/lib/chat/identidad-bearer";
import { enviarMensaje, prevalidarTexto } from "@/lib/chat/nucleos/enviar";
import { marcarLeido } from "@/lib/chat/nucleos/marcar-leido";
import { ocultarChat } from "@/lib/chat/nucleos/ocultar";
import { chatReadRateLimit, enforce, writeRateLimit } from "@/lib/rate-limit";

/**
 * POST /api/chat/como: el navegador manda, marca como leido u oculta un chat
 * como una cuenta dormida del telefono, con el token de acceso de esa cuenta en
 * `Authorization: Bearer`. La cookie es de la cuenta activa y aqui no se lee.
 *
 * Hace lo mismo que sendMessage, markAsRead y hideChat
 * (app/(marketplace)/chat/actions.ts): los mismos nucleos, el mismo rate limit
 * con la misma llave y los mismos textos de error. No hay revalidatePath ni
 * Set-Cookie: la cuenta del token no es la de la sesion de esta pestana.
 *
 * Con el interruptor de la bandeja unificada apagado la ruta no existe.
 */

/** En caracteres, como lo cuenta JavaScript. */
const TOPE_CUERPO = 16_384;
const SIN_CACHE = { "Cache-Control": "no-store" };

const uuid = z.string().uuid();
const uuidOpcional = uuid.nullable().optional();

// z.object descarta las claves que no conoce: un autor_id en el cuerpo no llega
// a ningun lado; el autor sale siempre del token.
const cuerpoSchema = z.discriminatedUnion("accion", [
  z.object({
    accion: z.literal("enviar"),
    chatId: uuid,
    // Sin tope aqui: el de 2000 se mide despues de quitar etiquetas, como en la accion.
    texto: z.string(),
    // 20 es solo el techo de la ruta; el de 5 fotos lo pone el nucleo, con su texto.
    adjuntos: z.array(chatAttachmentSchema).max(20).optional(),
    inquiryProductId: uuidOpcional,
    replyToMessageId: uuidOpcional,
    clave: uuidOpcional,
  }),
  z.object({ accion: z.literal("leer"), chatId: uuid }),
  z.object({ accion: z.literal("ocultar"), chatId: uuid }),
]);

type Cuerpo = z.infer<typeof cuerpoSchema>;
type CuerpoEnviar = Extract<Cuerpo, { accion: "enviar" }>;

function responder(status: number, cuerpo: unknown): Response {
  return Response.json(cuerpo, { status, headers: SIN_CACHE });
}

/**
 * El cuerpo como texto, o null si pasa del tope o no se puede leer. Se lee por
 * trozos y se corta en cuanto pasa del tope: un cuerpo enorme nunca se junta
 * entero en memoria, y todavia no se sabe quien llama.
 */
async function leerCuerpo(request: Request): Promise<string | null> {
  if (request.body === null) return "";
  const decodificador = new TextDecoder();
  let texto = "";
  try {
    const lector = request.body.getReader();
    for (;;) {
      const { done, value } = await lector.read();
      texto += done ? decodificador.decode() : decodificador.decode(value, { stream: true });
      if (texto.length > TOPE_CUERPO) {
        await lector.cancel().catch(() => undefined);
        return null;
      }
      if (done) return texto;
    }
  } catch {
    return null;
  }
}

async function leerAccion(request: Request): Promise<Cuerpo | null> {
  const texto = await leerCuerpo(request);
  if (texto === null) return null;
  try {
    const parsed = cuerpoSchema.safeParse(JSON.parse(texto));
    return parsed.success ? parsed.data : null;
  } catch {
    return null; // JSON roto
  }
}

async function enviar(ctx: ContextoChat, cuerpo: CuerpoEnviar): Promise<Response> {
  // El texto va crudo: el nucleo lo prevalida y lo limpia una sola vez.
  const resultado = await enviarMensaje(ctx, {
    chatId: cuerpo.chatId,
    texto: cuerpo.texto,
    adjuntos: cuerpo.adjuntos ?? [],
    inquiryProductId: cuerpo.inquiryProductId,
    replyToMessageId: cuerpo.replyToMessageId,
    clave: cuerpo.clave,
  });
  if ("error" in resultado) return responder(422, { error: resultado.error });
  return responder(200, { ok: true, datos: { id: resultado.data.id } });
}

async function leer(ctx: ContextoChat, chatId: string): Promise<Response> {
  const { ok, status } = await marcarLeido(ctx, chatId);
  return responder(status, { ok });
}

async function ocultar(ctx: ContextoChat, chatId: string): Promise<Response> {
  const resultado = await ocultarChat(ctx, chatId);
  if ("error" in resultado) return responder(422, { error: resultado.error });
  return responder(200, { ok: true });
}

/** Pasos 4 a 7: prevalidar, identidad, rate limit y nucleo. */
async function atender(cuerpo: Cuerpo, token: string): Promise<Response> {
  // Antes de Auth, como en sendMessage: un texto que nunca pasaria no gasta una llamada a GoTrue.
  if (cuerpo.accion === "enviar" && !prevalidarTexto(cuerpo.texto, cuerpo.adjuntos ?? []).ok) {
    return responder(422, { error: "Mensaje inválido" });
  }

  const identidad = await identidadBearer(token);
  if (!identidad.ok) return responder(identidad.status, { error: identidad.status === 401 ? "sesion" : "auth" });
  const ctx: ContextoChat = { supabase: identidad.supabase, userId: identidad.userId };

  // Las mismas cubetas que las acciones: escribir por la ruta o por la accion cuenta igual.
  const limite = cuerpo.accion === "leer"
    ? await enforce(chatReadRateLimit, `chat-read:${ctx.userId}`)
    : await enforce(writeRateLimit, `write:${ctx.userId}`);
  if (!limite.ok) return responder(429, { error: "limite" });

  if (cuerpo.accion === "enviar") return enviar(ctx, cuerpo);
  if (cuerpo.accion === "leer") return leer(ctx, cuerpo.chatId);
  return ocultar(ctx, cuerpo.chatId);
}

export async function POST(request: Request): Promise<Response> {
  if (!bandejaUnificadaActiva()) return new Response(null, { status: 404, headers: SIN_CACHE });

  // La misma comprobacion que app/api/chat/read/route.ts.
  if (request.headers.get("origin") !== new URL(request.url).origin) {
    return responder(403, { error: "origen" });
  }

  // Sin un Bearer con forma de JWT no hay red: ni GoTrue ni la base.
  const token = tokenBearer(request.headers);
  if (token === null) return responder(401, { error: "sesion" });

  const cuerpo = await leerAccion(request);
  if (cuerpo === null) return responder(400, { error: "datos" });

  try {
    return await atender(cuerpo, token);
  } catch (error) {
    // Sin extra: el cuerpo lleva el texto del mensaje y el token no sale de aqui.
    Sentry.captureException(error, { tags: { ruta: "chat-como", accion: cuerpo.accion } });
    return responder(503, { error: "servicio" });
  }
}
