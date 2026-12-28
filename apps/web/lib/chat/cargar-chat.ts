import type { ChatWindowProps } from "@/app/(marketplace)/chat/[id]/chat-window";
import type { SalesSeed } from "@/hooks/use-deferred-sales";
import { opaqueId } from "@/lib/atribucion/contrato";
import type { ContextoChat } from "./contexto";

/** Las props de datos de ChatWindow. Las de render las pone quien la pinta. */
export type DatosChat = Omit<ChatWindowProps, "readinessToken" | "initialSaleConfirmations" | "medirNavegacion">;

export type ResultadoCargarChat =
  | { estado: "ok"; datos: DatosChat }
  | { estado: "no_encontrado" }
  | { estado: "error"; motivo: "chat" | "mensajes" };

/**
 * La carga de /chat/<id> con el cliente de una cuenta: el chat, la semilla de
 * ventas, los 50 mensajes mas recientes, la sonda de catalogo y la consulta. En
 * el servidor la llama app/(marketplace)/chat/[id]/page.tsx con la cookie; en el
 * navegador servira para abrir el chat de otra cuenta. Isomorfo: ver contexto.ts.
 *
 * No decide la respuesta: devuelve un resultado y quien llama lo traduce (la
 * pagina, a la lista de chats o a un error con el texto de siempre).
 */
export async function cargarChat(
  ctx: ContextoChat,
  entrada: { chatId: string; consultaProducto?: string },
): Promise<ResultadoCargarChat> {
  const { supabase, userId } = ctx;
  const { chatId, consultaProducto } = entrada;

  // Solo el chat autorizado y sus mensajes frenan el primer contenido util.
  const consultaChat = supabase
    .from("chats")
    .select(
      `
      id, comprador_id, vendedor_id, ultimo_producto_id, producto_revision,
      deleted_at_comprador, deleted_at_vendedor,
      comprador:profiles!comprador_id(id, nombre, foto, trust_level, is_verified, es_vendedor, seller_type, nombre_negocio),
      vendedor:profiles!vendedor_id(id, nombre, foto, trust_level, is_verified, es_vendedor, seller_type, nombre_negocio),
      ultimo_producto:products_services!ultimo_producto_id(id, titulo, precio, modo_precio, precio_negociable, imagen_principal, creador_id, estatus, is_hidden, slug, categoria)
    `
    )
    .eq("id", chatId)
    .single();

  // Confirmaciones de venta pendientes y completadas del chat. La consulta se
  // arma aqui pero no sale hasta que se sabe que quien abre participa.
  const consultaVentas = supabase
    .from("sale_confirmations")
    .select(
      `
      id, product_id, buyer_id, seller_id, precio_acordado, cantidad,
      metodo_pago, tipo_entrega, status, initiated_by,
      buyer_confirmed, seller_confirmed, created_at, purchase_intent_message_id,
      products_services(id, titulo, slug, categoria, imagen_principal)
    `
    )
    .eq("chat_id", chatId)
    .in("status", ["pending_confirmation", "completed"])
    .order("created_at", { ascending: false })
    .limit(5);

  const { data: chat, error: errorChat } = await consultaChat;

  if (errorChat && errorChat.code !== "PGRST116") return { estado: "error", motivo: "chat" };
  if (!chat) return { estado: "no_encontrado" };

  // Solo quien participa: que la RLS deje ver el chat no basta.
  if (chat.comprador_id !== userId && chat.vendedor_id !== userId) return { estado: "no_encontrado" };

  // La semilla de ventas no frena la ventana: ChatWindow la espera ya montada.
  const semillaVentas: Promise<SalesSeed> = Promise.resolve(consultaVentas)
    .then(({ data, error }) => error ? { ok: false as const } : { ok: true as const, sales: data ?? [] },
      () => ({ ok: false as const }));

  // A5.1: los 50 MAS RECIENTES, pedidos en DESC e invertidos a ASC para pintar.
  // Con ASC LIMIT 50 un chat de mas de 50 mensajes abria en los primeros, sin
  // forma de llegar a los recientes. Cuando la pagina llega llena, el cursor de
  // "cargar anteriores" es initialMessages[0].created_at (el mas viejo de los
  // 50): con este orden getMessagesBefore tiene sentido.
  const esComprador = userId === chat.comprador_id;
  const borradoEn = esComprador ? chat.deleted_at_comprador : chat.deleted_at_vendedor;

  const mensajesRecientes = supabase
    .from("messages")
    .select("id, chat_id, autor_id, texto, attachments, created_at, leido_por_comprador, leido_por_vendedor, message_type, intent_status, publicacion_id, sale_confirmation_id")
    .eq("chat_id", chatId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(50);
  const consultaMensajes = borradoEn ? mensajesRecientes.gt("created_at", borradoEn) : mensajesRecientes;

  // ¿Alguno de los dos tiene algo publicado y disponible? Sin eso no hay venta
  // que confirmar, y el boton "Confirmar Venta" solo llevaba a "Ningun
  // participante tiene productos disponibles" (reporte de Pedro, 15-oct-2026).
  // Mismo filtro que loadChatCatalog, con el mismo cliente RLS, para que el
  // boton y el selector no se contradigan. Sale en paralelo con los mensajes.
  const consultaCatalogo = supabase
    .from("products_services")
    .select("id")
    .in("creador_id", [chat.comprador_id, chat.vendedor_id])
    .eq("estatus", "disponible")
    .eq("is_hidden", false)
    .limit(1);

  // La consulta nace en la ficha. El encabezado compartido puede cambiar
  // mientras otra persona está escribiendo o después de recargar el chat.
  // VICINO_BEHAVIOR_ATTRIBUTION_ENABLED no es NEXT_PUBLIC_: el navegador no la
  // ve, asi que alli esta consulta no sale.
  const idProductoConsultado = opaqueId(consultaProducto);
  const consultaDeProducto = idProductoConsultado && process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED === "true"
    ? supabase.from("products_services").select("id, titulo")
      .eq("id", idProductoConsultado)
      .eq("creador_id", esComprador ? chat.vendedor_id : chat.comprador_id)
      .eq("estatus", "disponible")
      .eq("is_hidden", false)
      .maybeSingle()
    : null;

  // Pintar y precargar es solo lectura. La ventana visible manda su acuse de
  // lectura aparte, sin frenar esta respuesta ni la cola de envio.
  const [{ data: mensajesDesc, error: errorMensajes }, catalogo, productoConsultado] = await Promise.all([
    consultaMensajes, consultaCatalogo, consultaDeProducto,
  ]);
  if (errorMensajes) return { estado: "error", motivo: "mensajes" };
  const mensajes = (mensajesDesc ?? []).slice().reverse();

  const otraPersona = esComprador
    ? (Array.isArray(chat.vendedor) ? chat.vendedor[0] : chat.vendedor)
    : (Array.isArray(chat.comprador) ? chat.comprador[0] : chat.comprador);
  const producto = Array.isArray(chat.ultimo_producto)
    ? chat.ultimo_producto[0]
    : chat.ultimo_producto;

  return {
    estado: "ok",
    datos: {
      chatId,
      inquiryProduct: productoConsultado?.data ?? null,
      deletedAt: borradoEn,
      currentUserId: userId,
      isBuyer: esComprador,
      otherUser: otraPersona ?? null,
      product: producto ?? null,
      productRevision: chat.producto_revision,
      initialMessages: mensajes,
      salesSeed: semillaVentas,
      // null = no se pudo saber: se deja el boton como estaba antes.
      hayProductosDisponibles: catalogo.error ? null : (catalogo.data?.length ?? 0) > 0,
    },
  };
}
