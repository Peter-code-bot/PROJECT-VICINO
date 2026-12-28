import * as Sentry from "@sentry/nextjs";
import { sendMessageSchema, type ChatAttachment } from "@vicino/shared";
import { inquiryContext, opaqueId } from "@/lib/atribucion/contrato";
import { traducirError } from "@/lib/errores/traducir";
import type { Database } from "@/types/database.types";
import type { ContextoChat } from "../contexto";
import { quitarEtiquetasHtml } from "../quitar-etiquetas";

/**
 * El filtro que corre antes de tocar Auth: texto de verdad, sin etiquetas HTML,
 * de 2000 caracteres como mucho y no vacio si no lleva fotos.
 *
 * Primero trim y despues quitar etiquetas, como siempre. No es idempotente:
 * "<b> hola </b>" da " hola " y una segunda pasada daria "hola". Por eso quien
 * llama a enviarMensaje le pasa el texto tal cual: el nucleo lo prevalida otra
 * vez y el texto se limpia una sola vez.
 */
export function prevalidarTexto(
  texto: unknown,
  adjuntos: readonly unknown[],
): { ok: true; texto: string } | { ok: false } {
  if (typeof texto !== "string") return { ok: false };
  // Strip HTML tags without entity-encoding: chat renders as plain text so React handles XSS
  const limpio = quitarEtiquetasHtml(texto.trim());
  if (limpio.length > 2000) return { ok: false };
  if (!limpio && adjuntos.length === 0) return { ok: false };
  return { ok: true, texto: limpio };
}

export interface EntradaEnviar {
  chatId: string;
  texto: string;
  adjuntos: ChatAttachment[];
  inquiryProductId?: string | null;
  replyToMessageId?: string | null;
  /** Una por mensaje, la misma en cada intento: con ella se guarda una sola vez. */
  clave?: string | null;
  /** Aviso que manda la app por el usuario (la cita agendada), no un mensaje que escribio. */
  avisoAutomatico?: boolean;
}

/** Con su tipo escrito, el INSERT compila igual con cada version de supabase-js. */
type MensajeNuevo = Database["public"]["Tables"]["messages"]["Insert"];

export type ResultadoEnviar = { success: true; data: { id: string } } | { error: string };

/**
 * Manda un mensaje, con texto, con fotos, o con las dos cosas, como la cuenta
 * de `ctx`. Lo llaman sendMessage (app/(marketplace)/chat/actions.ts) con la
 * cookie y, despues, la ruta del chat como otra cuenta. No aplica rate limit:
 * eso queda en quien llama.
 *
 * Corre solo en el servidor: VICINO_BEHAVIOR_ATTRIBUTION_ENABLED no es
 * NEXT_PUBLIC_, asi que el navegador no la ve.
 *
 * LOS ADJUNTOS VIAJAN EN EL MISMO INSERT, A PROPOSITO. La tentacion es insertar
 * el mensaje y despues actualizarlo con las fotos, y seria un fallo mudo:
 * messages NO TIENE NINGUNA POLICY DE UPDATE, asi que ese segundo paso afecta a
 * cero filas y PostgREST lo devuelve sin error. El mensaje quedaria publicado
 * sin sus fotos y nadie se enteraria.
 *
 * Las rutas se comprueban aqui Y en la base. La de aqui existe para dar un
 * mensaje legible; la que obliga de verdad es el constraint
 * messages_attachments_validos, porque la policy de INSERT de messages permite
 * escribir directamente desde el navegador con la llave anon — esta accion es
 * el camino normal, no el unico.
 *
 * MANDARLO DOS VECES CON LA MISMA CLAVE LO GUARDA UNA. Lo decide el indice unico
 * de messages por autor y clave: el segundo intento contesta 23505 y aqui se
 * devuelve el id del que ya estaba, buscado solo entre los de esa persona.
 */
export async function enviarMensaje(ctx: ContextoChat, entrada: EntradaEnviar): Promise<ResultadoEnviar> {
  const { supabase, userId } = ctx;
  const previo = prevalidarTexto(entrada.texto, entrada.adjuntos);
  if (!previo.ok) return { error: "Mensaje inválido" };

  const parsed = sendMessageSchema.safeParse({
    chat_id: entrada.chatId,
    texto: previo.texto,
    attachments: entrada.adjuntos,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Mensaje inválido" };
  }

  // Cada foto tiene que vivir bajo <chat>/<autor>/. Se comprueba con el chatId
  // ya validado y el userId del contexto, nunca con nada que venga del cliente.
  const prefijo = `${parsed.data.chat_id}/${userId}/`;
  if (parsed.data.attachments.some((a) => !a.path.startsWith(prefijo))) {
    return { error: "Adjunto inválido" };
  }

  // The private context is checked by SQL for buyer/chat/listing ownership.
  // Creating it has no contact effect. The message insert derives the fact
  // atomically, avoiding a second analytics write after delivery.
  let metricContext: string | null = null;
  const explicitReply = process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED === "true" ? opaqueId(entrada.replyToMessageId) : null;
  const inquiryProduct = opaqueId(entrada.inquiryProductId);
  if (process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED === "true" && inquiryProduct && !explicitReply) {
    try {
      const { data, error } = await supabase.rpc("crear_contexto_consulta_metricas", {
        p_chat_id: parsed.data.chat_id, p_publicacion_id: inquiryProduct,
      });
      if (!error) metricContext = inquiryContext(data);
    } catch { /* Deliver without attribution when its evidence is unavailable. */ }
  }

  const mensaje: MensajeNuevo = {
    chat_id: parsed.data.chat_id,
    autor_id: userId,
    texto: parsed.data.texto,
    attachments: parsed.data.attachments,
    ...(metricContext ? { metricas_contexto_id: metricContext } : {}),
    // BEFORE INSERT resolves only this authorized buyer message. A missing
    // context on an explicit reply must not fall back to a different inquiry.
    ...(explicitReply ? { metricas_respuesta_a: explicitReply } : {}),
  };
  const avisoAutomatico = entrada.avisoAutomatico === true;
  const clave = opaqueId(entrada.clave);
  const insertar = (marcarAviso: boolean, conClave = clave) => {
    const fila: MensajeNuevo = {
      ...mensaje,
      ...(conClave ? { clave_idempotencia: conClave } : {}),
      ...(marcarAviso ? { es_aviso_automatico: true } : {}),
    };
    return supabase.from("messages").insert(fila).select("id").single();
  };
  let escritura = await insertar(avisoAutomatico);
  if (clave && escritura.error?.code === "42501" && escritura.error.message.startsWith("permission denied")) {
    // La base aun no deja escribir la clave (20261231006400): no guardo nada, y el mensaje sale sin ella.
    escritura = await insertar(avisoAutomatico, null);
  }
  if (avisoAutomatico && escritura.error?.code === "PGRST204"
    && escritura.error.message.includes("es_aviso_automatico")) {
    // La caché de esquema rechazó el INSERT antes de escribir. Conservar el aviso durante el despliegue.
    escritura = await insertar(false);
  }
  const { data: inserted, error } = escritura;

  if (clave && error?.code === "23505" && error.message.includes("clave_idempotencia")) {
    const { data: yaGuardado, error: alBuscar } = await supabase.from("messages").select("id")
      .eq("autor_id", userId).eq("chat_id", parsed.data.chat_id).eq("clave_idempotencia", clave).maybeSingle();
    if (yaGuardado) return { success: true, data: { id: yaGuardado.id } };
    if (alBuscar) Sentry.captureException(alBuscar, { tags: { action: "enviarMensaje.clave" } });
    return { error: "No se pudo enviar el mensaje. Intenta de nuevo." };
  }
  if (error) {
    // 23514 es uno de los dos constraints de arriba rechazando la fila. Es lo
    // unico que separa "te falta algo" de "la base esta rota". Lo demas: el tope
    // de mensajes y la conversacion no disponible salen con su texto, que ya es
    // para la persona; lo que escribe Postgres, con el generico.
    if (error.code === "23514") return { error: "El mensaje o sus fotos no son válidos" };
    return { error: traducirError(error, "No se pudo enviar el mensaje. Intenta de nuevo.", (e) => Sentry.captureException(e, { tags: { action: "enviarMensaje" } })) };
  }
  if (!inserted) return { error: "No se pudo enviar el mensaje" };
  return { success: true, data: { id: inserted.id } };
}
