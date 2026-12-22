/**
 * Lo que vuelve a la caja del chat cuando un envio no se confirma, y como se
 * retira si al final si salio. Lo usa app/(marketplace)/chat/[id]/chat-window.tsx;
 * sin React, como sin-texto-del-fallo.ts.
 */
import { comparar, type Cursor } from "../realtime/reconciliar-chat";
import { leerAdjuntos } from "./attachments";
import { quitarEtiquetasHtml } from "./quitar-etiquetas";

/**
 * Una llamada cortada pudo dejar el mensaje guardado. No sirve el aviso general
 * (MENSAJE_SIN_RESPUESTA): pide recargar, y recargar borra lo devuelto.
 */
export const AVISO_SIN_CONFIRMAR = "No sabemos si tu mensaje salió. Míralo en la conversación antes de mandarlo otra vez.";

/** Un envio sin confirmar: lo que volvio a la caja y como reconocerlo si aparece. */
export interface Devuelto {
  /** El id provisional del envio. Empieza por su hora, asi que tambien da el orden. */
  id: string;
  texto: string;
  fotos: File[];
  /** Donde quedaron sus fotos. null si no subieron: no se mando, y ningun mensaje prueba lo contrario. */
  rutas: string[] | null;
  /** Lo que se le dijo a la persona cuando fallo. */
  aviso: string;
  /** Mensajes que ya se veian o que son de otro envio: no prueban que este saliera. */
  vistos: string[];
  /** Ultimo mensaje confirmado. Los de antes aparecen al subir por la conversacion. */
  desde: Cursor | null;
}

/** El texto de la caja: lo devuelto, en el orden en que se mando, y detras lo que se escribe. */
export interface Caja {
  texto: string;
  devueltos: Devuelto[];
}

export const CAJA_VACIA: Caja = { texto: "", devueltos: [] };

interface MensajeDelHilo {
  id: string;
  autor_id: string;
  texto: string;
  attachments: unknown;
  created_at: string | null;
}

const unir = (textos: string[]) => textos.filter(Boolean).join(" ");

/** Lo escrito detras de lo devuelto, o null si la persona ya cambio lo devuelto. */
function escritoDetras({ texto, devueltos }: Caja): string | null {
  const devuelto = unir(devueltos.map((d) => d.texto));
  if (!devuelto) return texto;
  if (texto === devuelto) return "";
  return texto.startsWith(`${devuelto} `) ? texto.slice(devuelto.length + 1) : null;
}

/** Devuelve un envio a la caja. Si la persona cambio lo anterior, eso ya es texto suyo. */
export function devolver(caja: Caja, nuevo: Devuelto): Caja {
  const escrito = escritoDetras(caja);
  const devueltos = [...(escrito === null ? [] : caja.devueltos), nuevo].sort((a, b) => (a.id < b.id ? -1 : 1));
  return { texto: unir([...devueltos.map((d) => d.texto), escrito ?? caja.texto]), devueltos };
}

/** Un mensaje que ya es de un envio no prueba que saliera otro con el mismo texto. */
export function conDueno(caja: Caja, ids: string[]): Caja {
  if (caja.devueltos.length === 0) return caja;
  return { ...caja, devueltos: caja.devueltos.map((d) => ({ ...d, vistos: [...d.vistos, ...ids] })) };
}

function esElEnvio(m: MensajeDelHilo, { texto, rutas, vistos, desde }: Devuelto): boolean {
  // El servidor guarda el texto sin lo que parece una etiqueta.
  if (!rutas || m.texto !== quitarEtiquetasHtml(texto) || !m.created_at || vistos.includes(m.id)) return false;
  if (desde && comparar({ id: m.id, created_at: m.created_at }, desde) <= 0) return false;
  return leerAdjuntos(m.attachments).map((a) => a.path).join() === rutas.join();
}

/**
 * Los devueltos que ya se ven en la conversacion si salieron: se quitan de la
 * caja para que un toque no los mande dos veces. Lo que la persona cambio no se
 * borra. null si no salio ninguno.
 */
export function retirarLosQueSalieron(caja: Caja, mensajes: readonly MensajeDelHilo[], autor: string) {
  const usados: string[] = [];
  const salieron = caja.devueltos.filter((d) => {
    const suyo = mensajes.find((m) => m.autor_id === autor && !usados.includes(m.id) && esElEnvio(m, d));
    if (suyo) usados.push(suyo.id);
    return !!suyo;
  });
  if (salieron.length === 0) return null;
  const escrito = escritoDetras(caja);
  const quedan = caja.devueltos.filter((d) => !salieron.includes(d));
  const texto = escrito === null ? caja.texto : unir([...quedan.map((d) => d.texto), escrito]);
  return {
    caja: conDueno({ texto, devueltos: quedan }, usados),
    fotos: salieron.flatMap((d) => d.fotos),
    /** Los avisos que sobran, y el que va en su lugar: el del ultimo que sigue en la caja. */
    avisos: salieron.map((d) => d.aviso),
    aviso: quedan.at(-1)?.aviso ?? "",
  };
}
