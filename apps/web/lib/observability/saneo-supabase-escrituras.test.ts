import assert from "node:assert/strict";
import test from "node:test";
import { conIntegracionReal, cuerposDeLaUltima } from "../pruebas/integracion-supabase";
import { REDACTADO, sanitizeBodySupabase } from "./saneo-supabase";

/*
 * Escrituras con .from() (insert y update con un objeto plano): la integracion
 * de Supabase manda su cuerpo en db.body y, cuando PostgREST responde con
 * error, en contexts.supabase.body, tambien en el servidor.
 *
 * Datos sinteticos: ninguna persona, telefono, correo ni folio reales. Los
 * correos y las URL van con dominio .invalid y los telefonos en ceros.
 */
const ID_FILA = "00000000-0000-4000-8000-000000000000";
const ID_PERSONA = "00000000-0000-4000-8000-000000000001";
const ID_OTRA_PERSONA = "00000000-0000-4000-8000-000000000002";
const ID_CHAT = "00000000-0000-4000-8000-000000000003";
const FECHA = "2026-12-06T12:00:00.000Z";
/** Solo va dentro de lo que se tacha: si aparece en lo que sale, se colo. */
const FECHA_AVISO = "2026-12-05T09:30:00.000Z";
const TELEFONO = "+52 000 000 0000";
const CORREO = "persona.sintetica@correo.invalid";
const NOMBRE = "Nombre Sintetico Apellido Inventado";
const USUARIO = "usuario_sintetico_prueba";
const BIO = "Bio sintetica, escribeme al 000 000 0000";
const FOTO = "https://sintetico.supabase.invalid/storage/v1/object/public/avatars/foto-sintetica.webp";
const UBICACION = "Calle Inventada 000, Colonia Sintetica";
const NEGOCIO = "Negocio Sintetico de Prueba";
const DESCRIPCION_NEGOCIO = "Descripcion sintetica del negocio: estamos en Calle Inventada 000";
/** Con formato de RFC y claves imposibles (ZZZZ): no es de nadie. */
const RFC_SINTETICO = ["ZZZZ", "000101", "ZZ0"].join("");
const TEXTO_DEL_CHAT = "Mensaje sintetico del chat: paso por ti a Calle Inventada 000, mi numero es 000 000 0000";
const NOTA_PRIVADA = "Nota sintetica para la otra persona: llego a las 5 a Calle Inventada 000";
const NOTA_DEL_EQUIPO = "Nota sintetica del equipo: la INE no coincide con Persona Sintetica";
/** Lo que la gente escribe para otros, con un telefono y una calle inventados. */
const TEXTO_LIBRE = "Texto sintetico para otros: escribeme al 000 000 0000 o ven a Calle Inventada 000";
const TEXTO_LIBRE_EN = "Synthetic text for others: text me at 000 000 0000 or visit Calle Inventada 000";
/** Con la forma de un folio de denuncia ante la autoridad, inventado. */
const FOLIO_AUTORIDAD = "FOLIO-SINTETICO-0000-ZZ";
const FOTO_PRODUCTO = "https://sintetico.supabase.invalid/storage/v1/object/public/product-media/foto-producto-0000.webp";
const FOTO_RESENA = "https://sintetico.supabase.invalid/storage/v1/object/public/review-media/foto-resena-0000.webp";
/** Como el aviso que arma la base cuando alguien comenta en una comunidad. */
const AVISO_CON_NOMBRE = `${NOMBRE} comento tu publicacion en Comunidad Sintetica`;
/** Sin entropia: tiene la forma de la llave de un pase, no es una. */
const LLAVE_DEL_PASE = "llave-sintetica-del-pase-0000000000000000";

type Escritura = {
  tabla: string;
  metodo: "insert" | "update" | "upsert";
  /** Donde la hace la app: el inventario del 6-dic-2026. */
  sitio: string;
  tachar: Readonly<Record<string, unknown>>;
  dejar: Readonly<Record<string, unknown>>;
};

/**
 * Las escrituras con datos de persona, cada una con lo que se tacha y lo que
 * se deja para diagnosticar. Las que dicen "escritura nueva" no las hace hoy
 * ningun .from(): son columnas de la misma tabla con el mismo tipo de dato, y
 * asi un .update() nuevo ya sale tachado.
 */
const ESCRITURAS_CON_DATOS_DE_PERSONA: readonly Escritura[] = [
  {
    // El texto del chat: lo mas privado de la app. Las fotos son rutas
    // <chat>/<autor>/<uuid>.webp de un bucket privado: solo ids.
    tabla: "messages",
    metodo: "insert",
    sitio: "app/(marketplace)/chat/actions.ts (sendMessage)",
    tachar: { texto: TEXTO_DEL_CHAT },
    dejar: {
      chat_id: ID_CHAT,
      autor_id: ID_PERSONA,
      attachments: [{ path: `${ID_CHAT}/${ID_PERSONA}/${ID_FILA}.webp`, tipo: "image", w: 1080, h: 1350 }],
      metricas_contexto_id: ID_FILA,
    },
  },
  {
    tabla: "respuestas_rapidas",
    metodo: "insert",
    sitio: "lib/chat/respuestas-rapidas.ts (guardarRespuesta)",
    tachar: { nombre: "Respuesta sintetica", texto: TEXTO_LIBRE },
    dejar: {},
  },
  {
    // Lo que quien vende apunta de un cliente: ni el cliente ni nadie mas lo ve.
    tabla: "fichas_de_cliente",
    metodo: "upsert",
    sitio: "lib/chat/ficha-de-cliente.ts (guardarFicha)",
    tachar: { etiquetas: ["Etiqueta sintetica"], recordar_que: NOTA_PRIVADA },
    dejar: { cliente_id: ID_OTRA_PERSONA, recordar_el: FECHA },
  },
  {
    tabla: "profiles",
    metodo: "update",
    sitio: "components/profile/avatar-with-upload.tsx",
    tachar: { foto: FOTO },
    dejar: {},
  },
  {
    // Lo demas del perfil que identifica o contacta a la persona, igual que en
    // los argumentos de las RPC del perfil. La ubicacion ya la tacha la regla global.
    tabla: "profiles",
    metodo: "update",
    sitio: "escritura nueva del perfil",
    tachar: {
      nombre: NOMBRE,
      display_name: NOMBRE,
      username: USUARIO,
      email: CORREO,
      telefono: TELEFONO,
      whatsapp_numero: TELEFONO,
      bio: BIO,
      nombre_negocio: NEGOCIO,
      descripcion_negocio: DESCRIPCION_NEGOCIO,
      rfc: RFC_SINTETICO,
      instagram_usuario: "cuenta_sintetica_instagram",
      tiktok_usuario: "cuenta_sintetica_tiktok",
      x_usuario: "cuenta_sintetica_x",
      telegram_usuario: "cuenta_sintetica_telegram",
      threads_usuario: "cuenta_sintetica_threads",
      pinterest_usuario: "cuenta_sintetica_pinterest",
      facebook_ruta: "cuenta.sintetica.facebook",
      linkedin_ruta: "in/cuenta-sintetica-linkedin",
      youtube_ruta: "@canal-sintetico-youtube",
      google_maps_url: "https://mapas.sintetico.invalid/lugar-sintetico-0000",
      google_resenas_url: "https://resenas.sintetico.invalid/negocio-sintetico-0000",
      ubicacion: UBICACION,
    },
    // Listas cerradas, banderas y pasos: sirven para diagnosticar.
    dejar: {
      es_vendedor: true,
      seller_type: "business",
      categoria_negocio: "comida",
      intereses: ["comida"],
      facebook_messenger: true,
      onboarding_paso: "foto",
    },
  },
  {
    // La nota del rechazo de verificacion. La regla tacha metadata entera: es
    // un objeto y la integracion solo ve sus claves de primer nivel. Quedan
    // action, target_type y target_id para diagnosticar.
    tabla: "audit_log",
    metodo: "insert",
    sitio: "escritura nueva de la bitacora, con nota del equipo",
    tachar: { metadata: { note: NOTA_DEL_EQUIPO } },
    dejar: { actor_id: ID_PERSONA, action: "reject_verification", target_type: "verification", target_id: ID_FILA },
  },
  {
    tabla: "audit_log",
    metodo: "insert",
    sitio: "escritura nueva de la bitacora, con folio y nota",
    tachar: { metadata: { authority_reference: FOLIO_AUTORIDAD, notes: NOTA_DEL_EQUIPO, notified_at: FECHA_AVISO } },
    dejar: { actor_id: ID_PERSONA, action: "notify_authority", target_type: "critical_report", target_id: ID_FILA },
  },
  {
    // La denuncia que escribe quien reporta: suele nombrar o citar a la otra persona.
    tabla: "reports",
    metodo: "insert",
    sitio: "app/api/reports/route.ts",
    tachar: { description: TEXTO_LIBRE },
    dejar: { reporter_id: ID_PERSONA, target_type: "product", target_id: ID_FILA, reason: "spam" },
  },
  {
    tabla: "reports",
    metodo: "update",
    sitio: "app/admin/moderation/actions.ts (resolveReport, dismissReport)",
    tachar: { resolution_notes: NOTA_DEL_EQUIPO },
    dejar: { status: "resolved", reviewed_by: ID_PERSONA, reviewed_at: FECHA },
  },
  {
    // El folio de la denuncia ante la autoridad y la nota del equipo.
    tabla: "critical_reports",
    metodo: "update",
    sitio: "app/admin/moderation/actions.ts (markAuthorityNotified)",
    tachar: { authority_notification_reference: FOLIO_AUTORIDAD, notes: NOTA_DEL_EQUIPO },
    dejar: { authority_notified_at: FECHA },
  },
  {
    tabla: "reviews",
    metodo: "insert",
    sitio: "app/(account)/historial/review/review-form.tsx",
    tachar: { comentario: TEXTO_LIBRE },
    dejar: {
      sale_confirmation_id: ID_FILA,
      product_id: ID_FILA,
      reviewer_id: ID_PERSONA,
      reviewed_id: ID_OTRA_PERSONA,
      review_type: "seller",
      rating: 5,
      fotos: [FOTO_RESENA],
    },
  },
  {
    tabla: "reviews",
    metodo: "update",
    sitio: "app/seller/reviews/actions.ts (respondToReview)",
    tachar: { respuesta: TEXTO_LIBRE },
    dejar: { respuesta_fecha: FECHA },
  },
  {
    tabla: "request_responses",
    metodo: "insert",
    sitio: "components/solicitudes/offers-list.tsx",
    tachar: { message_offer: TEXTO_LIBRE },
    dejar: { request_id: ID_FILA, seller_id: ID_PERSONA, price_offer: 250 },
  },
  {
    // La app solo la cierra (closePurchaseRequest); el texto lo escribe
    // create_purchase_request_v2, que ya lo tacha.
    tabla: "purchase_requests",
    metodo: "update",
    sitio: "escritura nueva del texto de la solicitud",
    tachar: { title: TEXTO_LIBRE, description: TEXTO_LIBRE },
    dejar: { status: "closed" },
  },
  {
    // La nota que quien compra deja al agendar: es para el vendedor.
    tabla: "appointments",
    metodo: "insert",
    sitio: "components/product/appointment-scheduler.tsx",
    tachar: { notes: NOTA_PRIVADA },
    dejar: {
      product_id: ID_FILA,
      buyer_id: ID_PERSONA,
      seller_id: ID_OTRA_PERSONA,
      appointment_date: "2026-12-07",
      appointment_start: "10:00",
      appointment_end: "11:00",
    },
  },
  {
    tabla: "sale_confirmations",
    metodo: "update",
    sitio: "app/(marketplace)/chat/actions.ts (cancelSale)",
    tachar: { cancel_reason: NOTA_PRIVADA },
    dejar: { status: "cancelled", cancelled_at: FECHA, cancelled_by: ID_PERSONA },
  },
  {
    // Hoy las escribe iniciar_confirmacion_venta, cuyo p_notas ya sale tachado.
    tabla: "sale_confirmations",
    metodo: "update",
    sitio: "escritura nueva de las notas de la venta",
    tachar: { notas: NOTA_PRIVADA },
    dejar: { cantidad: 2, precio_acordado: 150 },
  },
  {
    // Como en las comunidades: el titulo nombra el producto y dice cual fallo;
    // la descripcion es texto libre para otros y suele traer telefono o direccion.
    tabla: "products_services",
    metodo: "insert",
    sitio: "app/(marketplace)/vender/actions.ts (createProduct, updateProductFull)",
    tachar: { descripcion: TEXTO_LIBRE, ubicacion: UBICACION },
    dejar: {
      creador_id: ID_PERSONA,
      titulo: "Pan de muerto sintetico",
      precio: 150,
      modo_precio: "fijo",
      tipo: "producto",
      categoria: "comida",
      tipo_entrega: "pickup",
      estatus: "disponible",
      color: "rojo",
      imagen_principal: FOTO_PRODUCTO,
      galeria_imagenes: [FOTO_PRODUCTO],
      precio_negociable: false,
    },
  },
  {
    tabla: "products_services",
    metodo: "update",
    sitio: "escritura nueva de la traduccion",
    tachar: { descripcion_en: TEXTO_LIBRE_EN },
    dejar: { titulo_en: "Synthetic bread" },
  },
  {
    // Hoy la escribe rechazar_verificacion_con_fotos, cuyo p_note ya sale tachado.
    tabla: "seller_verification",
    metodo: "update",
    sitio: "escritura nueva de la nota del equipo",
    tachar: { reviewer_note: NOTA_DEL_EQUIPO },
    dejar: { status: "rejected", reviewed_at: FECHA },
  },
  {
    // La app solo las marca leidas; las crea la base. El mensaje nombra a la
    // otra persona; el titulo es una plantilla y data lleva ids y fechas.
    tabla: "notifications",
    metodo: "update",
    sitio: "escritura nueva del aviso",
    tachar: { mensaje: AVISO_CON_NOMBRE },
    dejar: {
      tipo: "comunidad_comentario",
      titulo: "Nuevo comentario",
      leida: true,
      data: { community_id: ID_FILA, post_id: ID_FILA },
    },
  },
  {
    // No es un dato de persona sino la llave con la que el pase se identifica
    // ante el servicio web de Apple Wallet: con ella se pide el pase, con el
    // nombre y los sellos de la persona. Las escrituras de hoy son versiones y fechas.
    tabla: "wallet_passes",
    metodo: "update",
    sitio: "escritura nueva de la llave del pase",
    tachar: { authentication_token: LLAVE_DEL_PASE },
    dejar: { version_deseada: 3, version_sincronizada: 3, ultimo_error: null, guardado_at: FECHA },
  },
];

/** Los textos de un valor, a cualquier profundidad: lo que no puede aparecer en lo que se manda. */
function textosDe(valor: unknown): string[] {
  if (typeof valor === "string") return [valor];
  if (Array.isArray(valor)) return valor.flatMap(textosDe);
  if (valor !== null && typeof valor === "object") return Object.values(valor).flatMap(textosDe);
  return [];
}

test("tacha los datos de persona de las escrituras con .from() y deja lo que sirve para diagnosticar", () => {
  for (const { tabla, sitio, tachar, dejar } of ESCRITURAS_CON_DATOS_DE_PERSONA) {
    for (const [columna, valor] of Object.entries(tachar)) {
      assert.equal(sanitizeBodySupabase(tabla, columna, valor), REDACTADO, `${tabla}.${columna} (${sitio})`);
    }
    for (const [columna, valor] of Object.entries(dejar)) {
      assert.deepEqual(sanitizeBodySupabase(tabla, columna, valor), valor, `${tabla}.${columna} (${sitio})`);
    }
  }
});

test("un null pasa tal cual: borrar la nota o el texto no lleva dato", () => {
  assert.equal(sanitizeBodySupabase("reports", "resolution_notes", null), null);
  assert.equal(sanitizeBodySupabase("appointments", "notes", null), null);
  assert.equal(sanitizeBodySupabase("reviews", "comentario", null), null);
});

test("la integracion real manda el mensaje del chat sin el texto, como lo inserta sendMessage", async () => {
  await conIntegracionReal(sanitizeBodySupabase, async (cliente, grabacion) => {
    const adjunto = { path: `${ID_CHAT}/${ID_PERSONA}/${ID_FILA}.webp`, tipo: "image", w: 1080, h: 1350 };
    const { error } = await cliente
      .from("messages")
      .insert({ chat_id: ID_CHAT, autor_id: ID_PERSONA, texto: TEXTO_DEL_CHAT, attachments: [adjunto] })
      .select("id")
      .single();

    assert.equal(error?.code, "42501");
    assert.equal(grabacion.contextos.length, 1);
    const esperado = { chat_id: ID_CHAT, autor_id: ID_PERSONA, texto: REDACTADO, attachments: [adjunto] };
    assert.deepEqual(cuerposDeLaUltima(grabacion), { span: esperado, error: esperado });
    const todo = JSON.stringify(grabacion);
    for (const huella of [TEXTO_DEL_CHAT, "Calle Inventada", "000 000 0000"]) {
      assert.ok(!todo.includes(huella), `quedo ${huella}`);
    }
  });
});

test("la integracion real manda el audit_log del rechazo sin la nota y con la accion", async () => {
  await conIntegracionReal(sanitizeBodySupabase, async (cliente, grabacion) => {
    await cliente.from("audit_log").insert({
      actor_id: ID_PERSONA,
      action: "reject_verification",
      target_type: "verification",
      target_id: ID_FILA,
      metadata: { note: NOTA_DEL_EQUIPO },
    });

    const esperado = {
      actor_id: ID_PERSONA,
      action: "reject_verification",
      target_type: "verification",
      target_id: ID_FILA,
      metadata: REDACTADO,
    };
    assert.deepEqual(cuerposDeLaUltima(grabacion), { span: esperado, error: esperado });
    assert.ok(!JSON.stringify(grabacion).includes("Persona Sintetica"));
  });
});

test("la integracion real manda cada escritura del inventario sin sus datos de persona", async () => {
  await conIntegracionReal(sanitizeBodySupabase, async (cliente, grabacion) => {
    for (const { tabla, metodo, sitio, tachar, dejar } of ESCRITURAS_CON_DATOS_DE_PERSONA) {
      const antes = grabacion.contextos.length;
      const cuerpo = { ...tachar, ...dejar };
      if (metodo === "insert") await cliente.from(tabla).insert(cuerpo);
      else if (metodo === "upsert") await cliente.from(tabla).upsert(cuerpo);
      else await cliente.from(tabla).update(cuerpo).eq("id", ID_FILA);
      assert.equal(grabacion.contextos.length, antes + 1, `${tabla} (${sitio}): sin error capturado`);
      const esperado = { ...Object.fromEntries(Object.keys(tachar).map((columna) => [columna, REDACTADO])), ...dejar };
      assert.deepEqual(cuerposDeLaUltima(grabacion), { span: esperado, error: esperado }, `${tabla} (${sitio})`);
    }
    const todo = JSON.stringify(grabacion);
    for (const { tachar } of ESCRITURAS_CON_DATOS_DE_PERSONA) {
      for (const huella of textosDe(tachar)) assert.ok(!todo.includes(huella), `quedo ${huella}`);
    }
  });
});
