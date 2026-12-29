// Piezas puras de send-push, sin imports remotos: corren en Deno (la funcion)
// y en node:test (scripts/test-send-push-avisos.ts). PT07, 27-sep-2026.

type Datos = Record<string, unknown>;

/** `base/id` si el dato es un uuid; si no, la lista. */
const ruta = (base: string, id: unknown, lista: string): string =>
  typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id) ? `${base}/${id}` : lista;

const abrirCita = (data: Datos): string => ruta("/citas", data.appointment_id, "/citas");
const abrirChat = (data: Datos): string => ruta("/chat", data.chat_id, "/chat");
const abrirSolicitud = (data: Datos): string => ruta("/solicitudes", data.request_id, "/?feed=solicitudes");

/** La pagina del evento; si falta su id, la de su comunidad. */
const abrirEvento = (data: Datos): string => {
  const comunidad = ruta("/comunidades", data.community_id, "");
  return comunidad ? ruta(`${comunidad}/eventos`, data.event_id, comunidad) : "/?feed=comunidades";
};

interface AvisoDeLaCampana {
  /** El interruptor de la app que lo calla (apps/web/lib/notificaciones/claves.ts). */
  readonly interruptor: "ventas" | "comunidades";
  readonly abre: (data: Datos) => string;
}

/**
 * Los avisos de la campana que tambien suenan en el telefono.
 *
 * Los tipos son los del disparador push_on_notification_pgnet, en la ultima migracion que lo
 * define, y las rutas, las de getNotificationHref (apps/web/lib/notificaciones/destino.ts), que
 * desde aqui no se puede importar. scripts/test-avisos-al-telefono-sql.ts y
 * scripts/test-send-push-avisos.ts fallan si alguna de las copias cambia sola.
 */
export const AVISOS_DE_LA_CAMPANA: ReadonlyMap<string, AvisoDeLaCampana> = new Map<string, AvisoDeLaCampana>([
  ["recordatorio_cita_1d", { interruptor: "ventas", abre: abrirCita }],
  ["recordatorio_cita_1h", { interruptor: "ventas", abre: abrirCita }],
  ["solicitud_oferta", { interruptor: "ventas", abre: abrirSolicitud }],
  ["recordatorio_cliente", { interruptor: "ventas", abre: abrirChat }],
  ["comunidad_evento_recordatorio", { interruptor: "comunidades", abre: abrirEvento }],
]);

/**
 * El interruptor de un mensaje. «Mensajes de chat» es lo que escribe una persona; lo que una
 * venta, una cita o un pago dejan escrito en el chat es de «Ventas y citas», y un tipo nuevo
 * tambien: los escribe la base.
 */
export const interruptorDelMensaje = (mensaje: Datos): "chat" | "ventas" =>
  mensaje.es_aviso_automatico !== true && (mensaje.message_type ?? "user_text") === "user_text" ? "chat" : "ventas";

/** Como empieza el mensaje que deja una cita nueva: avisarCitaEnChat (apps/web/app/(marketplace)/chat/actions.ts). */
export const CITA_EN_EL_CHAT = 'Agendé una cita para "';
/** Como empezaba antes de 20261231002500: lo manda todavia quien no ha recargado la app. */
export const CITA_EN_EL_CHAT_ANTES = 'Agende una cita para "';

/**
 * Los mensajes de un hecho que ya suena con su propia fila, que dice mas: la venta por confirmar
 * (iniciar_confirmacion_venta escribe las dos cosas a la vez) y la cita nueva. En el chat se
 * quedan; en el telefono suena uno. scripts/test-send-push-avisos.ts falla si la app cambia el
 * texto de la cita, que es lo unico que la distingue de una cancelada.
 */
export const yaSuenaPorOtroLado = ({ message_type, es_aviso_automatico, texto }: Datos): boolean =>
  message_type === "sale_proposed" ||
  (message_type === "user_text" && es_aviso_automatico === true &&
    [CITA_EN_EL_CHAT, CITA_EN_EL_CHAT_ANTES].some((inicio) => String(texto).startsWith(inicio)));

// El cliente de supabase-js se usa solo por su forma: from().select()...
// deno-lint-ignore no-explicit-any
export type Db = { from: (tabla: string) => any };

type FilaChat = Record<string, number | null | undefined>;

const sumar = (filas: FilaChat[] | null | undefined, columna: string) =>
  (filas ?? []).reduce((total, fila) => total + (Number(fila?.[columna]) || 0), 0);

/**
 * Pendientes del destinatario, con la MISMA semantica que la web
 * (apps/web/app/(marketplace)/layout.tsx): notificaciones sin leer que no son
 * de chat + mensajes sin leer como comprador + como vendedor + los que le
 * escriben por WhatsApp, Instagram y Messenger. Devuelve null si cualquiera de
 * las consultas falla: un numero inventado en el globo es peor que dejarlo como
 * esta.
 */
export async function contarNoLeidos(db: Db, userId: string): Promise<number | null> {
  const deOtraRed = (tabla: string) => db.from(tabla).select("no_leidos").eq("negocio_id", userId).gt("no_leidos", 0);
  try {
    const [notificaciones, comoComprador, comoVendedor, whatsapp, meta] = await Promise.all([
      db.from("notifications")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId)
        .eq("leida", false)
        .neq("tipo", "message"),
      // De los chats, los que ve en su lista: los mismos que lib/chat/nucleos/no-leidos.ts.
      db.from("chats").select("no_leidos_comprador").eq("comprador_id", userId).not("oculto_para_comprador", "is", true),
      db.from("chats").select("no_leidos_vendedor").eq("vendedor_id", userId).not("oculto_para_vendedor", "is", true),
      deOtraRed("conversaciones_whatsapp"),
      deOtraRed("conversaciones_meta"),
    ]);
    if ([notificaciones, comoComprador, comoVendedor, whatsapp, meta].some(({ error }) => error)) return null;
    return (notificaciones.count ?? 0) +
      sumar(comoComprador.data, "no_leidos_comprador") +
      sumar(comoVendedor.data, "no_leidos_vendedor") +
      sumar(whatsapp.data, "no_leidos") +
      sumar(meta.data, "no_leidos");
  } catch {
    return null;
  }
}

/**
 * aps del mensaje de iOS. Con badge null NO se manda la clave: iOS deja el
 * globo como esta (antes se mandaba siempre 1, que mentia en cuanto habia dos
 * pendientes). Un numero se recorta a entero >= 0.
 */
export function construirAps(titulo: string, cuerpo: string, badge: number | null): Record<string, unknown> {
  const aps: Record<string, unknown> = {
    alert: { title: titulo, body: cuerpo },
    sound: "default",
    "content-available": 1,
  };
  if (badge !== null && Number.isFinite(badge)) aps.badge = Math.max(0, Math.trunc(badge));
  return aps;
}

/**
 * FCM HTTP v1 responde 404 con errorCode UNREGISTERED cuando el token ya no
 * existe (app desinstalada, token rotado). Solo ese caso es "token muerto":
 * 400 INVALID_ARGUMENT, 403 SENDER_ID_MISMATCH o un 5xx NO lo son, y borrar el
 * token por ellos dejaria sin push a alguien que si lo tiene.
 */
export function esTokenMuerto(status: number, cuerpo: string): boolean {
  if (status !== 404) return false;
  try {
    const detalles = JSON.parse(cuerpo)?.error?.details;
    return Array.isArray(detalles) && detalles.some((d) => d?.errorCode === "UNREGISTERED");
  } catch {
    return false;
  }
}

/**
 * Quita el telefono de un token muerto SOLO si sigue siendo de esa cuenta. Un
 * error del DELETE se devuelve como fallo, nunca como exito.
 */
export async function soltarTokenMuerto(
  db: Db,
  userId: string,
  token: string,
): Promise<{ ok: true; filas: number } | { ok: false; error: unknown }> {
  try {
    const { data, error } = await db.from("dispositivos_push")
      .delete()
      .eq("user_id", userId)
      .eq("token", token)
      .select("token");
    if (error) return { ok: false, error };
    return { ok: true, filas: Array.isArray(data) ? data.length : 0 };
  } catch (error) {
    return { ok: false, error };
  }
}

/** A cuantos telefonos de una cuenta se avisa: los ultimos que abrieron la app. */
const TOPE_TELEFONOS = 10;

/**
 * Los tokens de los telefonos de la cuenta (dispositivos_push, 20261222001500).
 * Si no se pueden leer, lanza: no es lo mismo que no tener ninguno.
 */
export async function leerTelefonos(db: Db, userId: string): Promise<string[]> {
  const { data, error } = await db.from("dispositivos_push")
    .select("token")
    .eq("user_id", userId)
    .order("registrado_en", { ascending: false })
    .limit(TOPE_TELEFONOS);
  if (error) throw Object.assign(new Error(`Could not read devices: ${error.code ?? error.message}`), { code: error.code });
  return data.map((fila: { token: string }) => fila.token);
}

/** Lo que se espera a un dato de la venta: si tarda, el aviso sale sin el. */
const TOPE_DE_LA_VENTA_MS = 3_000;

/** Los id que contesta, o ninguno si no hay o no se pudo leer. Nunca lanza. */
// deno-lint-ignore no-explicit-any
async function idsDe(que: string, consulta: any): Promise<string[]> {
  try {
    const { data, error } = await consulta.abortSignal(AbortSignal.timeout(TOPE_DE_LA_VENTA_MS));
    if (error) throw error;
    return (data ?? []).map((fila: { id: string }) => fila.id);
  } catch (error) {
    console.warn("send-push: la venta se avisa sin saber", que, (error as { code?: unknown })?.code || "sin respuesta");
    return [];
  }
}

/** Lo que abre una venta: su chat; si no lo guardo, el de esas dos personas; si no tienen, el historial. */
export async function abrirVenta(db: Db, { chat_id, buyer_id, seller_id }: Datos): Promise<string> {
  const chat = chat_id ?? (await idsDe("su chat", db.from("chats").select("id").or(
    `and(comprador_id.eq.${buyer_id},vendedor_id.eq.${seller_id}),and(comprador_id.eq.${seller_id},vendedor_id.eq.${buyer_id})`,
  )))[0];
  return chat ? `/chat/${chat}` : "/historial";
}

/** El mismo rato que notify_sale_confirmation_created y apps/web/lib/chat/avisar-venta-cerrada.ts. */
const RATO_MS = 10 * 60_000;

/**
 * Si quien propone esta venta ya se la propuso dos veces en este rato a la misma persona, de la misma publicacion, y las
 * cancelo. Con una sola no: esa cancelacion sono, y lo ultimo que se oye no puede ser que ya no hay venta cuando hay una por
 * confirmar. De ahi en adelante las cancelaciones tampoco suenan (avisar-venta-cerrada.ts). Si no se puede saber, suena.
 */
export async function esVentaRepetida(db: Db, venta: Datos): Promise<boolean> {
  const creada = Date.parse(String(venta.created_at));
  if (Number.isNaN(creada)) return false;
  return (await idsDe("si se repite", db.from("sale_confirmations")
    .select("id")
    .eq("buyer_id", venta.buyer_id)
    .eq("seller_id", venta.seller_id)
    .eq("product_id", venta.product_id)
    .eq("initiated_by", venta.initiated_by)
    .eq("cancelled_by", venta.initiated_by)
    .neq("id", venta.id)
    .gt("created_at", new Date(creada - RATO_MS).toISOString())
    .limit(2))).length === 2;
}

type Envio = "enviado" | "quitado" | "fallo";

/**
 * Manda el aviso a cada telefono y dice que paso con cada uno. El fallo de uno
 * no frena a los demas. Nunca se registra un token. `alFallar` recibe el motivo
 * de cada fallo: con que estado lo rechazo FCM, o el error.
 */
export function avisarTelefonos(
  db: Db,
  userId: string,
  tokens: string[],
  enviar: (token: string) => Promise<Response>,
  alFallar: (motivo: unknown) => void = () => {},
): Promise<Envio[]> {
  return Promise.all(tokens.map(async (token): Promise<Envio> => {
    try {
      const respuesta = await enviar(token);
      if (respuesta.ok) return "enviado";
      // text() y no json(): FCM o un proxy pueden devolver HTML o nada, y
      // un json() que revienta tapaba el error real.
      const cuerpo = await respuesta.text();
      if (!esTokenMuerto(respuesta.status, cuerpo)) {
        console.error("FCM Error", respuesta.status, cuerpo.slice(0, 2000));
        alFallar({ status: respuesta.status });
        return "fallo";
      }
      // El token ya no existe en FCM (app desinstalada o token rotado).
      const limpieza = await soltarTokenMuerto(db, userId, token);
      if (limpieza.ok) {
        console.warn("send-push: token UNREGISTERED, se solto", JSON.stringify({ userId, filas: limpieza.filas }));
        return "quitado";
      }
      console.error("send-push: token UNREGISTERED y no se pudo soltar", JSON.stringify({ userId }));
      alFallar(limpieza.error);
    } catch (error) {
      console.error("send-push: no se pudo mandar a un telefono", error);
      alFallar(error);
    }
    return "fallo";
  }));
}
