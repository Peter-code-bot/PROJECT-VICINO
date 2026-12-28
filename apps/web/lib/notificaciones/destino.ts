export function esUuid(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);
}

/**
 * Lo que abre en el teléfono un aviso de los pagos (pagos_avisar_a, 20261231000300). send-push solo hace sonar los tipos
 * que ya conoce, así que estos van con el de una oferta y lo que abren viaja en el id: «pago-chat:<chat>:…» o
 * «pago-alerta:…». Con cualquier otro id, null.
 */
export function rutaDeAvisoDePago(id: unknown): string | null {
  if (typeof id !== "string") return null;
  const [que, chat] = id.split(":");
  if (que === "pago-alerta") return "/admin/pagos";
  if (que === "pago-chat") return esUuid(chat) ? `/chat/${chat}` : "/chat";
  return null;
}

export function getNotificationHref(
  tipo: string,
  data: Record<string, unknown>,
  esVendedor = false,
): string | null {
  switch (tipo) {
    case "cita_agendada":
    case "cita_cancelada":
    case "recordatorio_cita_1d":
    case "recordatorio_cita_1h":
      return data.appointment_id ? `/citas/${data.appointment_id}` : "/citas";
    case "recordatorio_cliente":
    case "message":
      return data.chat_id ? `/chat/${data.chat_id}` : "/chat";
    case "sale_confirmation":
    case "venta_cancelada":
      return data.chat_id ? `/chat/${data.chat_id}` : "/chat";
    // Pide la reseña, así que abre esa venta. Lo reciben las dos partes y no dice de qué
    // lado va: lo resuelve la página.
    case "sale_completed":
      return esUuid(data.sale_id) ? `/historial/review?sale=${data.sale_id}` : "/historial";
    // Quien vende la abre en su panel, que es donde puede responderla. El panel solo enseña
    // las de sus clientes, y a el no entra quien no vende: el perfil enseña las que ha
    // recibido de los dos lados, las 10 más recientes de cada uno. Los avisos guardados
    // antes de 20261222235200 no dicen de que lado es.
    case "review_reminder":
      return esVendedor && data.review_type !== "seller_to_buyer" ? "/seller/reviews" : "/perfil?tab=reviews";
    case "solicitud_oferta":
      return esUuid(data.request_id) ? `/solicitudes/${data.request_id}` : "/?feed=solicitudes";
    // Un pago que cambió abre el chat de esa venta. Una alerta es para administración y abre donde se atiende.
    case "aviso_de_pago":
      return esUuid(data.chat_id) ? `/chat/${data.chat_id}` : "/chat";
    case "alerta_de_pago":
      return "/admin/pagos";
    // Solo a cada admin (20261231006800): a quien nada más modera, esa página no le abre.
    case "moderacion_urgente":
      return "/admin/moderation/critical";
    // A quien reportó: solo que ya se revisó. No abre lo reportado ni dice qué se decidió.
    case "reporte_revisado":
      return null;
    case "trust_upgrade":
      return "/perfil";
    case "dispute":
      return "/historial";
    // Deep link al hilo (decision 11): data.post_id es la publicacion madre, no
    // el comentario; el hilo baja hasta el que dice el enlace (hilo-publicacion.tsx).
    case "comunidad_comentario":
      return esUuid(data.community_id) && esUuid(data.post_id)
        ? `/comunidades/${data.community_id}/publicacion/${data.post_id}${esUuid(data.comentario_id) ? `#comentario-${data.comentario_id}` : ""}`
        : esUuid(data.community_id)
          ? `/comunidades/${data.community_id}`
          : "/?feed=comunidades";
    case "comunidad_solicitud":
      return esUuid(data.community_id) ? `/comunidades/${data.community_id}/administrar` : "/?feed=comunidades";
    case "comunidad_solicitud_resuelta":
    case "comunidad_moderador":
      return esUuid(data.community_id) ? `/comunidades/${data.community_id}` : "/?feed=comunidades";
    // Avisos de eventos (nuevo, cambio, cancelado) y sus recordatorios: abren la pagina del evento.
    case "comunidad_evento":
    case "comunidad_evento_recordatorio":
      return esUuid(data.community_id) && esUuid(data.event_id)
        ? `/comunidades/${data.community_id}/eventos/${data.event_id}`
        : esUuid(data.community_id)
          ? `/comunidades/${data.community_id}`
          : "/?feed=comunidades";
    default:
      return null;
  }
}
