// Qué dice cada aviso del teléfono: quién y qué. Sin imports remotos: corre en Deno (la función)
// y en node:test (textos.test.ts y scripts/test-send-push-avisos.ts).
import type { Db } from "./avisos.ts";

type Datos = Record<string, unknown>;

export interface Texto {
  titulo: string;
  cuerpo: string;
}

// Lo que cabe en la pantalla de bloqueo: el título en un renglón y el cuerpo en cuatro.
const TOPE_TITULO = 50;
const TOPE_CUERPO = 178;
/** Un nombre largo no empuja fuera de la pantalla la fecha o el producto que van detrás. */
const TOPE_NOMBRE = 40;
/** Un nombre que tarda no detiene el aviso. */
const TOPE_LECTURA_MS = 3_000;

const DIAS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** Dónde empieza el carácter que ocupa `posicion`: cortar ahí no parte ninguno. */
function inicioDelCaracter(texto: string, posicion: number): number {
  try {
    const separador = new Intl.Segmenter("es", { granularity: "grapheme" });
    return separador.segment(texto).containing(posicion)?.index ?? posicion;
  } catch {
    // Sin Intl.Segmenter basta con no dejar medio emoji: los que pasan de 0xffff ocupan dos.
    return (texto.codePointAt(posicion - 1) ?? 0) > 0xffff ? posicion - 1 : posicion;
  }
}

/** Gemela de cortarTexto (apps/web/lib/cortar-texto.ts), que aquí dice con «…» que falta algo. */
export function recortar(texto: string, tope: number): string {
  if (texto.length <= tope) return texto;
  return `${texto.slice(0, inicioDelCaracter(texto, tope - 1)).trimEnd()}…`;
}

const enUnRenglon = (valor: unknown): string =>
  typeof valor === "string" ? valor.replace(/\s+/g, " ").trim() : "";

/** Lo que no va en la pantalla de bloqueo: un correo (misma regla que nombreSinCorreo) y lo que se lea como la app. */
const noVaEnPantalla = (nombre: string): boolean =>
  /[^\s@]@[^\s@]+\.\p{L}{2}/u.test(nombre) || /vicino/i.test(nombre.normalize("NFKD").replace(/\P{L}/gu, ""));

/**
 * El nombre que la app enseña de una cuenta, o "" si no hay uno que sirva. Con tienda es el del negocio,
 * nunca el de la persona. Gemela de publicProfileName(perfil, "") (packages/shared), que a su vez lo es
 * de profile_public_name (20261003213000).
 */
export function nombrePublico(perfil: Datos | null): string {
  const esTienda = perfil?.es_vendedor === true && perfil.seller_type === "business";
  const nombre = esTienda ? enUnRenglon(perfil.nombre_negocio) || "Tienda" : enUnRenglon(perfil?.nombre);
  return noVaEnPantalla(nombre) ? "" : nombre;
}

/**
 * "sáb 26 dic, 4:00 p. m.", o "" si la fecha o la hora no se entienden. Una cita guarda su día y su
 * hora en Puebla: se escriben tal cual, sin la zona del servidor.
 */
export function cuandoEs(fecha: unknown, hora: unknown): string {
  const f = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(fecha));
  const h = /^([01]\d|2[0-3]):([0-5]\d)/.exec(String(hora));
  if (!f || !h) return "";
  const dia = new Date(Date.UTC(Number(f[1]), Number(f[2]) - 1, Number(f[3])));
  if (dia.toISOString().slice(0, 10) !== f[0]) return "";
  const horas = Number(h[1]);
  const reloj = `${horas % 12 || 12}:${h[2]} ${horas < 12 ? "a. m." : "p. m."}`;
  return `${DIAS[dia.getUTCDay()]} ${dia.getUTCDate()} ${MESES[dia.getUTCMonth()]}, ${reloj}`;
}

/** Una fila por su id. Null si no está o no se pudo leer: nunca lanza ni deja esperando. */
async function leerFila(db: Db, tabla: string, columnas: string, id: unknown): Promise<Datos | null> {
  if (!id) return null;
  try {
    const { data, error } = await db.from(tabla)
      .select(columnas)
      .eq("id", id)
      .abortSignal(AbortSignal.timeout(TOPE_LECTURA_MS))
      .maybeSingle();
    if (error) throw error;
    return data ?? null;
  } catch (error) {
    console.warn("send-push: el aviso sale sin un dato", tabla, (error as { code?: unknown })?.code || "sin respuesta");
    return null;
  }
}

const nombreDe = async (db: Db, id: unknown): Promise<string> =>
  recortar(nombrePublico(await leerFila(db, "profiles", "nombre, es_vendedor, seller_type, nombre_negocio", id)), TOPE_NOMBRE);

const tituloDe = async (db: Db, id: unknown): Promise<string> =>
  enUnRenglon((await leerFila(db, "products_services", "titulo", id))?.titulo);

async function deLaCita(db: Db, cita: Datos): Promise<Texto> {
  const [nombre, servicio] = await Promise.all([nombreDe(db, cita.buyer_id), tituloDe(db, cita.product_id)]);
  const cuando = cuandoEs(cita.appointment_date, cita.appointment_start);
  return {
    titulo: servicio ? `Nueva cita: ${servicio}` : "¡Nueva solicitud de cita!",
    cuerpo: nombre && cuando ? `${nombre} · ${cuando}` : "Alguien ha solicitado reservar un servicio contigo.",
  };
}

async function deLaVenta(db: Db, venta: Datos): Promise<Texto> {
  // Lo acordado guarda el título de ese momento.
  const acordado = enUnRenglon((venta.terms_snapshot as Datos | null | undefined)?.title);
  const [nombre, producto] = await Promise.all([
    nombreDe(db, venta.initiated_by),
    acordado || tituloDe(db, venta.product_id),
  ]);
  return {
    titulo: "Confirma una venta",
    cuerpo: nombre && producto ? `${nombre} · ${producto}` : "Un usuario quiere confirmar la venta de un producto.",
  };
}

/**
 * Lo que dice un mensaje. La solicitud de compra la escribe la base (iniciar_conversacion) y empieza
 * con un nombre: aquí se quita, porque quién es lo dice el título.
 */
function delMensaje({ message_type, texto }: Datos): string {
  const dice = String(texto || "Tienes un nuevo mensaje");
  return message_type === "purchase_intent" ? dice.replace(/^(\S+ ).*? quiere comprar: /s, "$1Quiere comprar: ") : dice;
}

/** Ni quién escribió ni qué dice: es alguien de fuera de la app y esto sale con la pantalla bloqueada. */
const deOtraRed = (red: string): Texto => ({
  titulo: `Te escribieron por ${red}`,
  cuerpo: "Toca para leer y contestar.",
});

function delAviso(db: Db, tabla: string, fila: Datos): Promise<Texto> | Texto {
  if (tabla === "appointments") return deLaCita(db, fila);
  if (tabla === "sale_confirmations") return deLaVenta(db, fila);
  if (tabla === "conversaciones_whatsapp") return deOtraRed("WhatsApp");
  if (tabla === "conversaciones_meta") return deOtraRed(fila.plataforma === "instagram" ? "Instagram" : "Messenger");
  // La fila de la campana ya trae qué dice.
  if (tabla === "notifications") return { titulo: String(fila.titulo ?? ""), cuerpo: String(fila.mensaje ?? "") };
  return nombreDe(db, fila.autor_id).then((nombre) => ({
    titulo: nombre || "Nuevo mensaje en Vicino",
    cuerpo: delMensaje(fila),
  }));
}

/**
 * El texto del aviso de esa fila, que es la que mandó el disparador. Lo que no se pueda leer deja el
 * texto general en su renglón: un aviso no se pierde por no saber un nombre.
 */
export async function textoDelAviso(db: Db, tabla: string, fila: Datos): Promise<Texto> {
  const { titulo, cuerpo } = await delAviso(db, tabla, fila);
  return { titulo: recortar(titulo, TOPE_TITULO), cuerpo: recortar(cuerpo, TOPE_CUERPO) };
}
