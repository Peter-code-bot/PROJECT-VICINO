"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { revalidatePath } from "@/lib/revalidate-session";
import { drenarColaWallet } from "@/lib/wallet/sincronizar";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@/lib/supabase/server";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";
import type { ProductoChat } from "@/lib/chat/producto-activo";
import { quitarEtiquetasHtml } from "@/lib/chat/quitar-etiquetas";
import { loadChatCatalog, type CatalogoChat } from "@/lib/chat/catalogo-chat";
import type { Database } from "@/types/database.types";
import { inquiryContext, opaqueId } from "@/lib/atribucion/contrato";
import {
  sendMessageSchema,
  getOrCreateChatSchema,
  iniciarConversacionSchema,
  markChatReadSchema,
  createSaleConfirmationSchema,
  confirmSaleSchema,
  cancelSaleSchema,
  getChatProductsSchema,
  selectChatProductSchema,
  respondPurchaseIntentSchema,
  type ChatAttachment,
} from "@vicino/shared";
import { enforce, writeRateLimit, chatReadRateLimit } from "@/lib/rate-limit";
import {
  llamarIniciarConversacion,
  traducirErrorIniciarConversacion,
} from "@/lib/chat/iniciar-conversacion";

export async function getOrCreateChat(sellerId: string, productId?: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/login");

  const rate = await enforce(writeRateLimit, `write:${user.id}`);
  if (!rate.ok) return { error: rate.error };

  const parsed = getOrCreateChatSchema.safeParse({
    seller_id: sellerId,
    product_id: productId,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  }

  // Defense in depth: reject self-chat at the server boundary. The owner-
  // in-preview UX path is covered by the PreviewBanner + chat/page.tsx
  // redirect to /chat?selfChatError=1, but a direct POST that bypasses
  // the UI would still hit get_or_create_chat without this check.
  if (user.id === parsed.data.seller_id) {
    return { error: "No puedes iniciar un chat contigo mismo" };
  }

  // p_producto_id NO es nullable en la firma: es `UUID DEFAULT NULL`
  // (20260320000009_chats_messages.sql), y el generador de tipos lo expone
  // como argumento OPCIONAL, no como `string | null`. `undefined` hace que la
  // clave no viaje en el JSON de PostgREST y Postgres aplique su DEFAULT, que
  // es exactamente el NULL que mandaba antes: mismo chat, mismo
  // ultimo_producto_id, sin afirmar un tipo que la funcion no acepta.
  const { data: chatId, error } = await supabase.rpc("get_or_create_chat", {
    p_comprador_id: user.id,
    p_vendedor_id: parsed.data.seller_id,
    p_producto_id: parsed.data.product_id ?? undefined,
  });

  if (error) return { error: error.message };
  return { chatId };
}

/**
 * Contrato de contacto/compra en UNA operacion (rama feat/chat-intencion-idempotente).
 *
 * Obtiene o crea la conversacion con el vendedor y, si `intencion` es "compra",
 * registra el aviso "quiere comprar" con la clave de idempotencia que el
 * cliente genero al pintar el boton. La RPC iniciar_conversacion
 * (20260912300000) hace todo dentro de una transaccion: si falla el registro
 * de la intencion no queda ni el chat recien creado, y la accion devuelve
 * { error }, nunca exito a medias.
 *
 *   - Misma clave (F5, atras, doble toque, reintento por red): mismo chatId,
 *     mismo messageId, `repetida: true`, cero filas nuevas.
 *   - Clave nueva (otra vista de la ficha): intencion nueva en el MISMO chat.
 *   - Sin intencion: solo abre/obtiene el chat (`messageId: null`).
 *
 * El comprador es siempre quien llama (auth.uid() dentro de la RPC); el
 * vendedor y el producto se comprueban en la base (existencia, visibilidad,
 * que el producto sea de ese vendedor, bloqueo bidireccional, suspension). El
 * texto del aviso lo compone la base: no viaja desde el cliente.
 *
 * chat/page.tsx YA consume esta accion: es el unico camino por el que se abre
 * una conversacion desde la ficha de producto. `getOrCreateChat` sigue vivo
 * para `avisarCitaEnChat`, que abre chat sin intencion de compra.
 * Contrato completo en docs/CONTRATO-iniciar-conversacion.md.
 */
export async function iniciarConversacion(input: {
  sellerId: string;
  productId?: string;
  intencion?: "contacto" | "compra";
  clave?: string;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return { error: "No autenticado" };

  const rate = await enforce(writeRateLimit, `write:${user.id}`);
  if (!rate.ok) return { error: rate.error };

  const parsed = iniciarConversacionSchema.safeParse({
    seller_id: input.sellerId,
    product_id: input.productId,
    intencion: input.intencion ?? "contacto",
    clave: input.clave,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  }

  // La base tambien lo rechaza (22023); aqui solo se ahorra el viaje.
  if (user.id === parsed.data.seller_id) {
    return { error: "No puedes iniciar un chat contigo mismo" };
  }

  const { data, error } = await llamarIniciarConversacion(supabase, {
    p_vendedor_id: parsed.data.seller_id,
    p_producto_id: parsed.data.product_id,
    p_intencion: parsed.data.intencion,
    p_clave: parsed.data.clave,
  });

  if (error) {
    // Los codigos que la RPC levanta a proposito (42501, 22023, PT404, 23514,
    // PT409) son respuestas, no fallos: no ensucian Sentry. Todo lo demas si,
    // incluido un 23505 real del motor (el conflicto de negocio es PT409),
    // con el `details` de Postgres, que es donde el motor nombra la columna o
    // la policy que rechazo.
    if (!["42501", "22023", "PT404", "23514", "PT409"].includes(error.code)) {
      Sentry.captureException(error, {
        tags: { action: "iniciarConversacion" },
        extra: {
          sellerId: parsed.data.seller_id,
          productId: parsed.data.product_id,
          intencion: parsed.data.intencion,
          code: error.code,
          details: error.details,
          hint: error.hint,
        },
      });
    }
    return { error: traducirErrorIniciarConversacion(error) };
  }

  if (!data) {
    Sentry.captureMessage("iniciarConversacion: respuesta con forma inesperada", "error");
    return { error: "No se pudo abrir la conversación. Inténtalo de nuevo en un momento." };
  }

  return {
    chatId: data.chat_id,
    messageId: data.message_id,
    chatNuevo: data.chat_nuevo,
    mensajeNuevo: data.mensaje_nuevo,
    repetida: data.repetida,
  };
}

/**
 * A5.1: cursor-based load-older for chat history.
 *
 * Returns messages strictly OLDER than `cursor` (ISO timestamp of the
 * currently-oldest message in view), ordered ASC for prepend at the
 * top of the existing list. `nextCursor` is the created_at of the
 * OLDEST returned item if the page was full; null otherwise (signals
 * "no more pages" to use-infinite-cursor.hasMore).
 *
 * RLS enforced: the SSR initial 50 in app/(marketplace)/chat/[id]/page.tsx
 * uses the same Supabase client and the same chats/messages policies.
 * If a user is not a participant of `chatId`, the SELECT returns 0 rows.
 */
export async function getMessagesBefore(
  chatId: string,
  cursor: string,
  limit: number = 30,
): Promise<{
  items: Array<{
    id: string;
    chat_id: string;
    autor_id: string;
    texto: string;
    attachments: unknown;
    // Los tres nullables salen del esquema real de `messages`: created_at y
    // los dos leido_por_* tienen DEFAULT, no NOT NULL. En la practica nunca
    // llegan vacios, pero el tipo no puede prometer lo que la base no obliga.
    created_at: string | null;
    leido_por_comprador: boolean | null;
    leido_por_vendedor: boolean | null;
    message_type?: string | null;
    intent_status?: string | null;
    publicacion_id?: string | null;
    sale_confirmation_id?: string | null;
  }>;
  nextCursor: string | null;
  error?: string;
}> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { items: [], nextCursor: null, error: "No autenticado" };

  // CODEX M4 fix: validate the cursor BEFORE issuing the query. The
  // cursor is a client-supplied string; if it is not a valid ISO
  // timestamp, Supabase/Postgres rejects the cast with a verbose
  // message ("invalid input syntax for type timestamp with time zone")
  // that would leak DB internals to the client. Return a generic
  // error instead and never touch the DB on a malformed cursor.
  if (Number.isNaN(Date.parse(cursor))) {
    return { items: [], nextCursor: null, error: "Cursor invalido" };
  }

  // CODEX H2 fix: clamp the limit so a hostile direct caller cannot
  // request a huge page. 50 is generous for the chat load-older case
  // (the default is 30) without exposing the table to a 10k-row scan.
  const safeLimit = Math.min(Math.max(1, limit), 50);

  // Fetch DESC by created_at + .lt(cursor) to get the immediately-older
  // page. Reverse to ASC for the call-site to prepend without
  // additional sort. nextCursor = the oldest (now first) item's
  // created_at if the page filled; null otherwise.
  // Fetch the chat to check soft-delete timestamps for the current user
  const { data: chat } = await supabase
    .from("chats")
    .select("comprador_id, vendedor_id, deleted_at_comprador, deleted_at_vendedor")
    .eq("id", chatId)
    .single();

  if (!chat) return { items: [], nextCursor: null, error: "Chat no encontrado" };
  if (user.id !== chat.comprador_id && user.id !== chat.vendedor_id) {
    return { items: [], nextCursor: null, error: "No autorizado" };
  }

  const isBuyer = user.id === chat.comprador_id;
  const deletedAt = isBuyer ? chat.deleted_at_comprador : chat.deleted_at_vendedor;

  const messagesQuery = supabase
    .from("messages")
    .select(
      "id, chat_id, autor_id, texto, attachments, created_at, leido_por_comprador, leido_por_vendedor, message_type, intent_status, publicacion_id, sale_confirmation_id",
    )
    .eq("chat_id", chatId)
    .lt("created_at", cursor)
    .order("created_at", { ascending: false })
    .limit(safeLimit);

  if (deletedAt) {
    messagesQuery.gt("created_at", deletedAt);
  }

  const { data, error } = await messagesQuery;

  if (error) return { items: [], nextCursor: null, error: error.message };

  const items = (data ?? []).reverse();
  // El cursor ES un created_at: si el mensaje mas viejo de esta pagina no
  // trae uno, no hay siguiente pagina que pedir y se corta aqui en vez de
  // inventar una marca de tiempo que dejaria fuera mensajes reales.
  const nextCursor = items.length === safeLimit ? items[0]?.created_at ?? null : null;
  return { items, nextCursor };
}

/**
 * Manda un mensaje, con texto, con fotos, o con las dos cosas.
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
 */
export async function sendMessage(
  chatId: string,
  texto: string,
  attachments: ChatAttachment[] = [],
  inquiryProductId?: string | null,
  replyToMessageId?: string | null,
) {
  return guardarMensaje({ chatId, texto, attachments, inquiryProductId, replyToMessageId });
}

async function guardarMensaje({
  chatId,
  texto,
  attachments = [],
  inquiryProductId,
  replyToMessageId,
  avisoAutomatico = false,
}: {
  chatId: string;
  texto: string;
  attachments?: ChatAttachment[];
  inquiryProductId?: string | null;
  replyToMessageId?: string | null;
  avisoAutomatico?: boolean;
}) {
  if (typeof texto !== "string") return { error: "Mensaje inválido" };
  // Strip HTML tags without entity-encoding: chat renders as plain text so React handles XSS
  const safeTexto = quitarEtiquetasHtml(texto.trim());
  if (safeTexto.length > 2000) return { error: "Mensaje inválido" };
  if (!safeTexto && attachments.length === 0) return { error: "Mensaje inválido" };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return { error: "No autenticado" };

  const rate = await enforce(writeRateLimit, `write:${user.id}`);
  if (!rate.ok) return { error: rate.error };

  const parsed = sendMessageSchema.safeParse({
    chat_id: chatId,
    texto: safeTexto,
    attachments,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Mensaje inválido" };
  }

  // Cada foto tiene que vivir bajo <chat>/<autor>/. Se comprueba con el chatId
  // ya validado y el user.id de la sesion, nunca con nada que venga del cliente.
  const prefijo = `${parsed.data.chat_id}/${user.id}/`;
  if (parsed.data.attachments.some((a) => !a.path.startsWith(prefijo))) {
    return { error: "Adjunto inválido" };
  }

  // The private context is checked by SQL for buyer/chat/listing ownership.
  // Creating it has no contact effect. The message insert derives the fact
  // atomically, avoiding a second analytics write after delivery.
  let metricContext: string | null = null;
  const explicitReply = process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED === "true" ? opaqueId(replyToMessageId) : null;
  const inquiryProduct = opaqueId(inquiryProductId);
  if (process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED === "true" && inquiryProduct && !explicitReply) {
    try {
      const { data, error } = await supabase.rpc("crear_contexto_consulta_metricas", {
        p_chat_id: parsed.data.chat_id, p_publicacion_id: inquiryProduct,
      });
      if (!error) metricContext = inquiryContext(data);
    } catch { /* Deliver without attribution when its evidence is unavailable. */ }
  }

  const mensaje = {
    chat_id: parsed.data.chat_id,
    autor_id: user.id,
    texto: parsed.data.texto,
    attachments: parsed.data.attachments,
    ...(metricContext ? { metricas_contexto_id: metricContext } : {}),
    ...(explicitReply ? { metricas_respuesta_a: explicitReply } : {}),
  };
  const insertar = (marcarAviso: boolean) => supabase.from("messages")
    .insert(marcarAviso ? { ...mensaje, es_aviso_automatico: true } : mensaje)
    .select("id").single();
  let escritura = await insertar(avisoAutomatico);
  if (avisoAutomatico && escritura.error?.code === "PGRST204"
    && escritura.error.message.includes("es_aviso_automatico")) {
    // La caché de esquema rechazó el INSERT antes de escribir. Conservar el aviso durante el despliegue.
    escritura = await insertar(false);
  }
  const { data: inserted, error } = escritura;

  if (error) {
    // 23514 es uno de los dos constraints de arriba rechazando la fila. Es lo
    // unico que separa "te falta algo" de "la base esta rota", y sin traducirlo
    // el usuario veria el texto crudo de Postgres.
    if (error.code === "23514") return { error: "El mensaje o sus fotos no son válidos" };
    return { error: error.message };
  }
  if (!inserted) return { error: "No se pudo enviar el mensaje" };
  return { success: true as const, data: { id: inserted.id } };
}

/**
 * Deja constancia en el chat de que se agendo una cita (item 99).
 *
 * Se hace desde el servidor y NO desde el trigger de la base, aunque el
 * trigger parezca el sitio natural. Tres razones concretas, comprobadas:
 *
 *   - notify_appointment_created lleva `SET search_path TO ''`, y las
 *     funciones anidadas que no traen SET propio lo HEREDAN. El primer
 *     trigger que dispararia un INSERT en messages moriria por referencias
 *     sin cualificar. Fallaria siempre, no a veces.
 *   - Su cuerpo es un unico BEGIN ... EXCEPTION, que en PL/pgSQL es una
 *     subtransaccion. Si el codigo de chat anadido despues fallara, se
 *     revertiria tambien el INSERT en notifications que ya habia funcionado:
 *     por anadir una comodidad se perderia el aviso que si servia.
 *   - get_or_create_chat resuelve el comprador con auth.uid(), asi que desde
 *     un trigger con service_role no hay actor y desde una cita creada por el
 *     vendedor colocaria el chat al reves.
 *
 * Es ADITIVO a proposito: la cita ya esta guardada y los avisos ya se
 * mandaron cuando esto corre. Si falla, no se deshace nada y la persona no
 * pierde su cita — solo se queda sin el mensaje en el chat.
 *
 * El texto se compone AQUI y no llega del cliente: asi el mensaje de "cita
 * agendada" dice siempre lo mismo y no puede usarse para colar texto ajeno
 * con la apariencia de un aviso del sistema.
 */
export async function avisarCitaEnChat(params: {
  sellerId: string;
  productId: string;
  tituloProducto: string;
  fecha: string; // YYYY-MM-DD
  hora: string;  // HH:MM
}) {
  const chat = await getOrCreateChat(params.sellerId, params.productId);
  // getOrCreateChat devuelve { chatId } o { error }. Comprobado leyendo su
  // return, no deducido de como se llama en otros sitios.
  if ("error" in chat || !chat.chatId) {
    return { error: "error" in chat ? chat.error : "No se pudo abrir el chat" };
  }

  const [anio, mes, dia] = params.fecha.split("-");
  const cuando = dia && mes ? `${dia}/${mes}` : params.fecha;
  void anio;

  const texto =
    `Agende una cita para "${params.tituloProducto}" el ${cuando} a las ${params.hora}.`;

  return guardarMensaje({ chatId: chat.chatId, texto, avisoAutomatico: true });
}

export async function markAsRead(chatId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return { ok: false, status: 401 };

  const rate = await enforce(chatReadRateLimit, `chat-read:${user.id}`);
  if (!rate.ok) return { ok: false, status: 429 };

  const parsed = markChatReadSchema.safeParse({ chat_id: chatId });
  if (!parsed.success) return { ok: false, status: 400 };

  // Verify membership here as well: historical DB definitions of this
  // SECURITY DEFINER RPC differ. Never trust a client-supplied user ID.
  const { data: chat, error: chatError } = await supabase.from("chats")
    .select("comprador_id, vendedor_id").eq("id", parsed.data.chat_id).maybeSingle();
  if (chatError) return { ok: false, status: 503 };
  if (!chat || (chat.comprador_id !== user.id && chat.vendedor_id !== user.id)) return { ok: false, status: 404 };

  // mark_messages_as_read es SECURITY DEFINER y levanta 'unauthenticated',
  // 'chat not found' o 'forbidden: no eres participante de este chat' como
  // excepcion. El await pelado descartaba el { error } entero, asi que un
  // contador de no leidos pegado no dejaba rastro en ningun lado.
  const { error: markReadErr } = await supabase.rpc("mark_messages_as_read", {
    p_chat_id: parsed.data.chat_id,
    p_user_id: user.id,
  });

  // Solo se registra: marcar leido es un efecto secundario de abrir el chat y
  // no debe romper nada de cara al usuario. Sentry conserva el `details` de
  // Postgres, que es donde el motor nombra la columna o la policy.
  if (markReadErr) {
    Sentry.captureException(markReadErr, {
      tags: { action: "markAsRead" },
      extra: {
        chatId: parsed.data.chat_id,
        code: markReadErr.code,
        details: markReadErr.details,
        hint: markReadErr.hint,
      },
    });
    return { ok: false, status: 503 };
  }
  return { ok: true, status: 200 };
}

type ChatContractError = { error: string; code: string };

function chatContractError(error: { code?: string; hint?: string } | null): ChatContractError {
  if (error?.code === "PT409") {
    if (error.hint === "intent_already_accepted") return { error: "Esta solicitud ya fue aceptada.", code: "INTENT_ALREADY_ACCEPTED" };
    if (error.hint === "intent_already_rejected") return { error: "Esta solicitud ya fue rechazada.", code: "INTENT_ALREADY_REJECTED" };
    if (error.hint === "legacy_intent_recreate") return { error: "Esta solicitud anterior no conserva sus condiciones. Envía una solicitud nueva o usa Confirmar venta.", code: "LEGACY_INTENT" };
    if (error.hint === "price_required") return { error: "El producto seleccionado no tiene un precio definido.", code: "PRICE_REQUIRED" };
    if (error.hint === "price_changed") return { error: "El precio cambió. Actualiza el producto y revisa el total antes de confirmar.", code: "PRICE_CHANGED" };
    if (error.hint === "product_changed") return { error: "El producto del chat cambió. Actualiza la selección y revisa los datos.", code: "PRODUCT_CHANGED" };
    if (error.hint === "pending_confirmation") return { error: "Ya hay una confirmación en curso.", code: "PENDING_CONFIRMATION" };
    if (error.hint === "idempotency_conflict") return { error: "Este envío corresponde a otra operación. Revisa la confirmación del chat.", code: "IDEMPOTENCY_CONFLICT" };
    return { error: "Esta confirmación ya no está pendiente. Actualiza el chat.", code: "CONFIRMATION_CLOSED" };
  }
  if (error?.code === "PT404") return { error: "El chat o el producto ya no está disponible.", code: "NOT_AVAILABLE" };
  if (error?.code === "42501") return { error: "No tienes permiso para realizar esta operación.", code: "FORBIDDEN" };
  if (error?.code === "22023") return { error: "Revisa los datos de la operación.", code: "INVALID_INPUT" };
  // A transport error does not establish whether the transaction committed.
  // Keep the same idempotency key and payload for a safe retry.
  return { error: "No se pudo comprobar el resultado. Reintenta el mismo envío.", code: "UNAVAILABLE" };
}

export async function getChatProducts(input: { chatId: string; sellerId?: string; query?: string }): Promise<CatalogoChat | ChatContractError> {
  const parsed = getChatProductsSchema.safeParse(input);
  if (!parsed.success) return { error: "Búsqueda inválida.", code: "INVALID_INPUT" };
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError && authError.name !== "AuthSessionMissingError") return chatContractError(null);
    if (!user) return { error: "Inicia sesión para continuar.", code: "UNAUTHENTICATED" };
    const rate = await enforce(chatReadRateLimit, `chat-products:${user.id}`);
    if (!rate.ok) return { error: rate.error, code: "RATE_LIMITED" };
    const { data: chat, error: chatError } = await supabase.from("chats")
      .select("comprador_id,vendedor_id").eq("id", parsed.data.chatId).maybeSingle();
    if (chatError) return chatContractError(chatError);
    if (!chat || (user.id !== chat.comprador_id && user.id !== chat.vendedor_id)) {
      return { error: "Chat no disponible.", code: "NOT_AVAILABLE" };
    }
    const participants = [chat.comprador_id, chat.vendedor_id];
    if (parsed.data.sellerId && !participants.includes(parsed.data.sellerId)) {
      return { error: "El vendedor no pertenece a esta conversación.", code: "INVALID_INPUT" };
    }
    return await loadChatCatalog(supabase, participants, parsed.data.sellerId, parsed.data.query);
  } catch {
    return chatContractError(null);
  }
}

export async function selectChatProduct(input: { chatId: string; productId: string; expectedRevision: number }): Promise<{ data: { product: ProductoChat; revision: number } } | ChatContractError> {
  const parsed = selectChatProductSchema.safeParse(input);
  if (!parsed.success) return { error: "Selección inválida.", code: "INVALID_INPUT" };
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError && authError.name !== "AuthSessionMissingError") return chatContractError(null);
    if (!user) return { error: "Inicia sesión para continuar.", code: "UNAUTHENTICATED" };
    const rate = await enforce(writeRateLimit, `write:${user.id}`);
    if (!rate.ok) return { error: rate.error, code: "RATE_LIMITED" };
    const { data, error } = await supabase.rpc("seleccionar_producto_chat", {
      p_chat_id: parsed.data.chatId, p_producto_id: parsed.data.productId,
      p_revision_esperada: parsed.data.expectedRevision,
    });
    if (error) return chatContractError(error);
    const result = data as { product: ProductoChat; revision: number } | null;
    if (!result?.product || !Number.isInteger(result.revision)) return chatContractError(null);
    await revalidatePath(`/chat/${parsed.data.chatId}`);
    return { data: result };
  } catch {
    return chatContractError(null);
  }
}

export async function createSaleConfirmation(data: {
  productId: string;
  chatId: string;
  expectedRevision: number;
  idempotencyKey: string;
  precioAcordado: number;
  cantidad: number;
  metodoPago?: string | null;
  notas?: string | null;
  tipoEntrega?: "pickup" | "envio" | null;
}) {
  const parsed = createSaleConfirmationSchema.safeParse({
    product_id: data?.productId, chat_id: data?.chatId,
    producto_revision: data?.expectedRevision, clave_idempotencia: data?.idempotencyKey,
    precio_acordado: data?.precioAcordado, cantidad: data?.cantidad,
    metodo_pago: data?.metodoPago, notas: data?.notas, tipo_entrega: data?.tipoEntrega,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos inválidos", code: "INVALID_INPUT" };
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError && authError.name !== "AuthSessionMissingError") return chatContractError(null);
    if (!user) return { error: "Inicia sesión para continuar.", code: "UNAUTHENTICATED" };
    const rate = await enforce(writeRateLimit, `write:${user.id}`);
    if (!rate.ok) return { error: rate.error, code: "RATE_LIMITED" };
    const { data: result, error } = await supabase.rpc("iniciar_confirmacion_venta", {
      p_chat_id: parsed.data.chat_id, p_producto_id: parsed.data.product_id,
      p_revision_esperada: parsed.data.producto_revision, p_clave: parsed.data.clave_idempotencia,
      p_precio: parsed.data.precio_acordado, p_cantidad: parsed.data.cantidad,
      p_metodo_pago: parsed.data.metodo_pago ?? undefined, p_notas: parsed.data.notas ?? undefined,
      p_tipo_entrega: parsed.data.tipo_entrega ?? undefined,
    });
    if (error) return chatContractError(error);
    const response = result as { confirmation: Database["public"]["Tables"]["sale_confirmations"]["Row"]; repeated: boolean } | null;
    if (!response?.confirmation?.id) return chatContractError(null);
    await revalidatePath(`/chat/${parsed.data.chat_id}`);
    return { confirmation: response.confirmation, repeated: response.repeated };
  } catch {
    return chatContractError(null);
  }
}

export async function confirmSale(saleConfirmationId: string) {
  const parsed = confirmSaleSchema.safeParse({ sale_confirmation_id: saleConfirmationId });
  if (!parsed.success) return { error: "Confirmación inválida.", code: "INVALID_INPUT" };
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError && authError.name !== "AuthSessionMissingError") return chatContractError(null);
    if (!user) return { error: "Inicia sesión para continuar.", code: "UNAUTHENTICATED" };
    const rate = await enforce(writeRateLimit, `write:${user.id}`);
    if (!rate.ok) return { error: rate.error, code: "RATE_LIMITED" };
    const { data, error } = await supabase.rpc("confirmar_venta", { p_confirmacion_id: parsed.data.sale_confirmation_id });
    if (error) return chatContractError(error);
    const result = data as { success: boolean; alreadyConfirmed: boolean; chat_id: string | null } | null;
    if (!result?.success) return chatContractError(null);
    if (result.chat_id) await revalidatePath(`/chat/${result.chat_id}`);
    // Lealtad: si la venta se completo, el sello ya esta puesto por el
    // disparador; los pases de Wallet se actualizan ahora y no en el cron diario.
    if (!result.alreadyConfirmed) after(() => drenarColaWallet());
    return { success: true, alreadyConfirmed: result.alreadyConfirmed };
  } catch {
    return chatContractError(null);
  }
}
export async function cancelSale(saleConfirmationId: string, reason?: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return { error: "No autenticado" };

  const rate = await enforce(writeRateLimit, `write:${user.id}`);
  if (!rate.ok) return { error: rate.error };

  const parsed = cancelSaleSchema.safeParse({
    sale_confirmation_id: saleConfirmationId,
    reason,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  }

  const { data: cancelled, error } = await supabase
    .from("sale_confirmations")
    .update({
      status: "cancelled",
      cancelled_at: new Date().toISOString(),
      cancelled_by: user.id,
      cancel_reason: parsed.data.reason ?? null,
    })
    .eq("id", parsed.data.sale_confirmation_id)
    .eq("status", "pending_confirmation")
    .select("chat_id")
    .maybeSingle();

  if (error) return { error: error.message };
  if (!cancelled) {
    // If we get here without an error, it means the update matched 0 rows.
    // This could be because the status is no longer pending, or RLS blocked it.
    return { error: "No se pudo cancelar: la confirmación ya fue modificada o no tienes permiso." };
  }
  
  if (cancelled.chat_id) await revalidatePath(`/chat/${cancelled.chat_id}`);
  return { success: true };
}

export async function getTotalUnreadChats() {
  const supabase = await createClient();
  const {
    data: { user }, error: authError,
  } = await supabase.auth.getUser();
  if (authError && authError.name !== "AuthSessionMissingError") return { count: 0, userId: null, error: "No se pudo actualizar el contador" };
  if (!user) return { count: 0, userId: null, error: null };

  const [{ data: buyerChats, error: buyerError }, { data: sellerChats, error: sellerError }, whatsapp] = await Promise.all([
    supabase.from("chats").select("no_leidos_comprador").eq("comprador_id", user.id),
    supabase.from("chats").select("no_leidos_vendedor").eq("vendedor_id", user.id),
    // Las conversaciones de WhatsApp salen en la misma lista de /chat, asi
    // que sus no leidos cuentan en el mismo globo. La RLS deja ver solo las
    // del negocio con sesion; quien no tiene numero conectado suma 0.
    BANDEJA_WHATSAPP_ACTIVA
      ? supabase.from("conversaciones_whatsapp").select("no_leidos").eq("negocio_id", user.id).gt("no_leidos", 0)
      : Promise.resolve({ data: [] as { no_leidos: number }[], error: null }),
  ]);

  if (buyerError || sellerError) return { count: 0, userId: user.id, error: "No se pudo actualizar el contador" };
  // Un fallo SOLO de WhatsApp no apaga el contador de los chats de VICINO.
  if (whatsapp.error) Sentry.captureException(whatsapp.error, { tags: { action: "getTotalUnreadChats", paso: "whatsapp" } });
  return { userId: user.id, error: null, count: (
    (buyerChats?.reduce((sum, c) => sum + (c.no_leidos_comprador ?? 0), 0) ?? 0) +
    (sellerChats?.reduce((sum, c) => sum + (c.no_leidos_vendedor ?? 0), 0) ?? 0) +
    (whatsapp.data?.reduce((sum, c) => sum + (c.no_leidos ?? 0), 0) ?? 0)
  ) };
}

export async function hideChat(chatId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return { error: "No autenticado" };

  // Misma cubeta `write:` que el resto de escrituras, NO un identificador
  // propio: en Upstash la clave es prefijo + identificador, asi que inventar
  // uno nuevo aqui no compartiria cuota, abriria una paralela y subiria el
  // techo real por usuario sin que nadie lo decidiera. Es el fallo que ya
  // tiene `follow:`.
  const rate = await enforce(writeRateLimit, `write:${user.id}`);
  if (!rate.ok) return { error: rate.error };

  const { data: chat } = await supabase
    .from("chats")
    .select("comprador_id, vendedor_id")
    .eq("id", chatId)
    .single();

  if (!chat) return { error: "Chat no encontrado" };
  if (chat.comprador_id !== user.id && chat.vendedor_id !== user.id)
    return { error: "Sin permiso" };

  const isBuyer = chat.comprador_id === user.id;
  const updates = isBuyer
    ? { oculto_para_comprador: true, deleted_at_comprador: new Date().toISOString() }
    : { oculto_para_vendedor: true, deleted_at_vendedor: new Date().toISOString() };

  const { error } = await supabase
    .from("chats")
    .update(updates)
    .eq("id", chatId);

  if (error) return { error: error.message };

  await revalidatePath("/chat");
  return { success: true };
}


export async function respondPurchaseIntent(input: {
  messageId: string;
  action: "aceptar" | "rechazar";
  price?: number; quantity?: number; notes?: string;
}): Promise<{
  success: boolean;
  status: "accepted" | "rejected";
  repeated: boolean;
  confirmation?: Database["public"]["Tables"]["sale_confirmations"]["Row"] | null;
} | ChatContractError> {
  const parsed = respondPurchaseIntentSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos inválidos", code: "INVALID_INPUT" };
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError && authError.name !== "AuthSessionMissingError") return chatContractError(null);
    if (!user) return { error: "Inicia sesión para continuar.", code: "UNAUTHENTICATED" };
    const rate = await enforce(writeRateLimit, `write:${user.id}`);
    if (!rate.ok) return { error: rate.error, code: "RATE_LIMITED" };

    const { data, error } = await supabase.rpc("responder_intencion_compra", {
      p_message_id: parsed.data.messageId,
      p_accion: parsed.data.action,
      p_precio: parsed.data.price, p_cantidad: parsed.data.quantity, p_notas: parsed.data.notes,
    });
    if (error) return chatContractError(error);

    const result = data as {
      success: boolean;
      status: "accepted" | "rejected";
      chat_id?: string;
      repeated: boolean;
      confirmation?: Database["public"]["Tables"]["sale_confirmations"]["Row"] | null;
    } | null;

    if (!result?.success) return chatContractError(null);

    if (result.chat_id) {
      await revalidatePath(`/chat/${result.chat_id}`);
    }

    return {
      success: true,
      status: result.status,
      repeated: result.repeated,
      confirmation: result.confirmation ?? null,
    };
  } catch {
    return chatContractError(null);
  }
}
