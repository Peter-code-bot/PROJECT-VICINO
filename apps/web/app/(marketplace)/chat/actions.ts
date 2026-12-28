"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { revalidatePath } from "@/lib/revalidate-session";
import { drenarColaWallet } from "@/lib/wallet/sincronizar";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@/lib/supabase/server";
import { BANDEJA_META_ACTIVA } from "@/lib/redes/bandera";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";
import type { ProductoChat } from "@/lib/chat/producto-activo";
import { loadChatCatalog, type CatalogoChat } from "@/lib/chat/catalogo-chat";
import type { Database } from "@/types/database.types";
import {
  getOrCreateChatSchema,
  iniciarConversacionSchema,
  createSaleConfirmationSchema,
  confirmSaleSchema,
  cancelSaleSchema,
  getChatProductsSchema,
  selectChatProductSchema,
  respondPurchaseIntentSchema,
  type ChatAttachment,
} from "@vicino/shared";
import { SESION_CERRADA } from "@/lib/auth/aviso-de-cierre";
import { esFaltaDeSesion } from "@/lib/auth/falta-de-sesion";
import { enforce, writeRateLimit, chatReadRateLimit } from "@/lib/rate-limit";
import { traducirError } from "@/lib/errores/traducir";
import { esHintPagos, mensajePagos } from "@/lib/pagos/errores";
import {
  llamarIniciarConversacion,
  traducirErrorIniciarConversacion,
} from "@/lib/chat/iniciar-conversacion";
import { enviarMensaje, prevalidarTexto } from "@/lib/chat/nucleos/enviar";
import { marcarLeido } from "@/lib/chat/nucleos/marcar-leido";
import { ocultarChat } from "@/lib/chat/nucleos/ocultar";
import { mensajesAnteriores, SIN_LOS_ANTERIORES, type ResultadoAnteriores } from "@/lib/chat/nucleos/anteriores";
import { contarNoLeidos, type ResultadoNoLeidos } from "@/lib/chat/nucleos/no-leidos";
import { avisarSolicitudRechazada, avisarVentaCerrada } from "@/lib/chat/avisar-venta-cerrada";
import { hayBloqueoEntre } from "@/lib/chat/bloqueo-entre";
import { diaYHora } from "@/lib/citas/dia-y-hora";
import type { ContextoChat } from "@/lib/chat/contexto";
import { LIMITE_POR_RED } from "@/lib/chat/fila-externa";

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

  if (error) {
    return {
      error: traducirError(error, "No se pudo abrir la conversación. Inténtalo de nuevo en un momento.", (e) =>
        Sentry.captureException(e, { tags: { action: "getOrCreateChat" } })),
    };
  }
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
 * A5.1: cursor-based load-older for chat history, con la sesion de la cookie.
 * La consulta vive en lib/chat/nucleos/anteriores.ts.
 */
export async function getMessagesBefore(
  chatId: string,
  cursor: string,
  limit: number = 30,
): Promise<ResultadoAnteriores> {
  const supabase = await createClient();
  const {
    data: { user }, error: authError,
  } = await supabase.auth.getUser();
  if (!user) {
    // El chat pinta tal cual lo que diga aqui. Si Auth no contesto, no se sabe que la sesion se haya cerrado.
    const cerrada = !authError || esFaltaDeSesion(authError);
    return { items: [], nextCursor: null, error: cerrada ? SESION_CERRADA : SIN_LOS_ANTERIORES };
  }

  return mensajesAnteriores({ supabase, userId: user.id }, { chatId, cursor, limit });
}

/**
 * Manda un mensaje, con texto, con fotos, o con las dos cosas, con la sesion de
 * la cookie. El insert y sus reglas viven en lib/chat/nucleos/enviar.ts.
 */
export async function sendMessage(
  chatId: string,
  texto: string,
  attachments: ChatAttachment[] = [],
  inquiryProductId?: string | null,
  replyToMessageId?: string | null,
  clave?: string | null,
) {
  return guardarMensaje({ chatId, texto, attachments, inquiryProductId, replyToMessageId, clave });
}

async function guardarMensaje({
  chatId,
  texto,
  attachments = [],
  inquiryProductId,
  replyToMessageId,
  clave,
  avisoAutomatico = false,
}: {
  chatId: string;
  texto: string;
  attachments?: ChatAttachment[];
  inquiryProductId?: string | null;
  replyToMessageId?: string | null;
  clave?: string | null;
  avisoAutomatico?: boolean;
}) {
  // Antes de Auth y del rate limit, como siempre: un texto que no pasa no gasta
  // ni una consulta ni la cuota.
  if (!prevalidarTexto(texto, attachments).ok) return { error: "Mensaje inválido" };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return { error: "No autenticado" };

  const rate = await enforce(writeRateLimit, `write:${user.id}`);
  if (!rate.ok) return { error: rate.error };

  // El texto va tal cual: enviarMensaje lo prevalida otra vez y asi se limpia
  // una sola vez (ver prevalidarTexto).
  const resultado = await enviarMensaje(
    { supabase, userId: user.id },
    { chatId, texto, adjuntos: attachments, inquiryProductId, replyToMessageId, clave, avisoAutomatico },
  );
  if ("error" in resultado) return { error: resultado.error };
  return { success: true as const, data: { id: resultado.data.id } };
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

  // Lo reconocen por este texto send-push (CITA_EN_EL_CHAT, avisos.ts) y activacion_revisar_dia (20261231002500).
  const texto =
    `Agendé una cita para "${params.tituloProducto}" el ${diaYHora(params.fecha, params.hora)}.`;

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

  // La membresia, la RPC y su reporte a Sentry viven en lib/chat/nucleos/marcar-leido.ts.
  return marcarLeido({ supabase, userId: user.id }, chatId);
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
    if (error.hint === "pending_confirmation") return { error: "Este chat ya tiene una venta por confirmar. Confírmenla o cancélenla antes de abrir otra.", code: "PENDING_CONFIRMATION" };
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
    // Con un bloqueo ya solo se puede cancelar, y quien tenia el chat abierto todavia ve este boton.
    const { data: venta, error: errorVenta } = await supabase.from("sale_confirmations")
      .select("buyer_id, seller_id").eq("id", parsed.data.sale_confirmation_id).maybeSingle();
    if (errorVenta) return chatContractError(null);
    if (venta && await hayBloqueoEntre(venta.buyer_id, venta.seller_id)) return chatContractError({ code: "PT404" });
    const { data, error } = await supabase.rpc("confirmar_venta", { p_confirmacion_id: parsed.data.sale_confirmation_id });
    if (error) return chatContractError(error);
    const result = data as { success: boolean; alreadyConfirmed: boolean; chat_id: string | null } | null;
    if (!result?.success) return chatContractError(null);
    if (result.chat_id) await revalidatePath(`/chat/${result.chat_id}`);
    // Lealtad: si la venta se completo, el sello ya esta puesto por el
    // disparador; los pases de Wallet se actualizan ahora y no en el cron diario.
    if (!result.alreadyConfirmed) after(() => drenarColaWallet());
    return { success: true, alreadyConfirmed: result.alreadyConfirmed };
  } catch (error) {
    // La integracion de Sentry no vigila los conteos, y uno que falla llega sin motivo: un aviso en blanco es el del bloqueo.
    Sentry.captureException(error, { tags: { action: "confirmSale" } });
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
    .select("id, chat_id, product_id, buyer_id, seller_id, initiated_by, terms_snapshot")
    .maybeSingle();

  if (error) {
    // Una venta con orden de pago no se cancela aqui, y el hint dice desde donde.
    if (esHintPagos(error.hint)) return { error: mensajePagos(error.hint) };
    return { error: traducirError(error, "No se pudo cancelar la venta. Intenta de nuevo.", (e) => Sentry.captureException(e, { tags: { action: "cancelSale" } })) };
  }
  if (!cancelled) {
    // If we get here without an error, it means the update matched 0 rows.
    // This could be because the status is no longer pending, or RLS blocked it.
    return { error: "No se pudo cancelar: la confirmación ya fue modificada o no tienes permiso." };
  }

  // Solo llega aqui quien de verdad cambio la fila: un doble toque avisa una vez.
  await avisarVentaCerrada({ supabase, userId: user.id }, cancelled);

  if (cancelled.chat_id) await revalidatePath(`/chat/${cancelled.chat_id}`);
  return { success: true };
}

/** Sin sesion (o con Auth caido) no hay userId; con sesion es el resultado del nucleo. */
export type ResultadoTotalNoLeidos = ResultadoNoLeidos | { count: 0; userId: null; error: string | null };

export async function getTotalUnreadChats(): Promise<ResultadoTotalNoLeidos> {
  const supabase = await createClient();
  const {
    data: { user }, error: authError,
  } = await supabase.auth.getUser();
  if (authError && authError.name !== "AuthSessionMissingError") return { count: 0, userId: null, error: "No se pudo actualizar el contador" };
  if (!user) return { count: 0, userId: null, error: null };

  // Las conversaciones de WhatsApp, Instagram y Messenger salen en la misma lista
  // de /chat, asi que sus no leidos cuentan en el mismo globo. Solo los de la
  // cuenta con sesion: las dormidas cuentan sus chats de VICINO en el navegador
  // (contarNoLeidos).
  const ctx = { supabase, userId: user.id };
  const apagada = { count: 0, error: null };
  const [vicino, whatsapp, redes] = await Promise.all([
    contarNoLeidos(ctx),
    BANDEJA_WHATSAPP_ACTIVA ? noLeidosDeOtraRed(ctx, "conversaciones_whatsapp") : apagada,
    BANDEJA_META_ACTIVA ? noLeidosDeOtraRed(ctx, "conversaciones_meta") : apagada,
  ]);
  if (vicino.error) return vicino;
  // Un fallo SOLO de otra red no apaga el contador de los chats de VICINO.
  for (const [paso, { error }] of Object.entries({ whatsapp, redes })) {
    if (error) Sentry.captureException(error, { tags: { action: "getTotalUnreadChats", paso } });
  }
  return { ...vicino, count: vicino.count + whatsapp.count + redes.count };
}

/**
 * Los no leidos que el negocio con sesion tiene en otra red. La RLS deja ver solo
 * sus conversaciones; quien no tiene una cuenta conectada suma 0. Cuenta las mismas
 * que se ven en la lista (LIMITE_POR_RED): una que no se pudiera abrir dejaria el
 * globo encendido.
 */
async function noLeidosDeOtraRed(
  { supabase, userId }: ContextoChat,
  tabla: "conversaciones_whatsapp" | "conversaciones_meta",
): Promise<{ count: number; error: unknown }> {
  const { data, error } = await supabase
    .from(tabla)
    .select("no_leidos")
    .eq("negocio_id", userId)
    .gt("no_leidos", 0)
    .order("ultimo_mensaje_at", { ascending: false, nullsFirst: false })
    .limit(LIMITE_POR_RED);
  return { count: data?.reduce((sum, c) => sum + (c.no_leidos ?? 0), 0) ?? 0, error };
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

  // Que lado se oculta lo decide lib/chat/nucleos/ocultar.ts.
  const resultado = await ocultarChat({ supabase, userId: user.id }, chatId);
  if ("error" in resultado) return { error: resultado.error };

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

    // `repeated`: ya estaba rechazada, y quien la mando ya lo sabe.
    if (result.status === "rejected" && !result.repeated) {
      await avisarSolicitudRechazada({ supabase, userId: user.id }, parsed.data.messageId);
    }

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
