/**
 * Lo que comparten servidor y cliente de la bandeja de Instagram y Messenger, sin
 * dependencias de servidor. Los codigos y los topes salen de la documentacion de la
 * plataforma de Messenger, consultada el 22-dic-2026.
 */
import { cleanDisplayName } from "@vicino/shared";

import {
  CODIGO_CUENTA_PERSONAL,
  CODIGO_HAY_QUE_RECONECTAR,
  CODIGO_LLAVE_EN_DUDA,
  CODIGO_MENSAJES_APAGADOS,
  CODIGO_RESPUESTA_INESPERADA,
  CODIGO_SIN_CONFIGURAR,
} from "@/lib/whatsapp/presentacion";
import { duracionCorta, type EstadoVentana } from "@/lib/whatsapp/ventana";

export type Red = "instagram" | "messenger";

/** La base guarda la plataforma como texto con dos valores posibles. */
export const redDe = (plataforma: string): Red => (plataforma === "instagram" ? "instagram" : "messenger");

export const NOMBRE_DE_RED: Record<Red, string> = { instagram: "Instagram", messenger: "Messenger" };

/** El tope de Meta y como lo cuenta: Instagram en bytes (una letra con acento son dos). */
export const LARGO_DE_RED: Record<Red, { maximo: number; medir: (texto: string) => number }> = {
  instagram: { maximo: 1000, medir: (texto) => new TextEncoder().encode(texto).length },
  messenger: { maximo: 2000, medir: (texto) => texto.length },
};

export interface ContactoDeRed {
  plataforma: string;
  nombre_perfil: string | null;
  usuario_perfil: string | null;
}

/** Los avisos de Meta no traen el nombre: hasta que lo da, se dice de que red escribe. */
export function nombreDeContacto({ plataforma, nombre_perfil, usuario_perfil }: ContactoDeRed): string {
  if (nombre_perfil) return cleanDisplayName(nombre_perfil);
  return usuario_perfil ? `@${usuario_perfil}` : `Cliente de ${NOMBRE_DE_RED[redDe(plataforma)]}`;
}

const NO_COMPATIBLE = "[Mensaje no compatible con la bandeja]";

const ETIQUETA_TIPO: Record<string, string> = {
  image: "[Imagen]",
  audio: "[Audio]",
  video: "[Video]",
  file: "[Archivo]",
  sticker: "[Sticker]",
  share: "[Publicación compartida]",
  story_mention: "[Mención en una historia]",
  story_reply: "[Respuesta a una historia]",
  template: "[Mensaje con botones]",
  postback: "[Botón]",
  deleted: "[Mensaje eliminado]",
};

/** Lo que se pinta de un mensaje: su texto, y que es cuando no es solo texto. */
export function textoDeMensajeDeRed({ tipo, texto }: { tipo: string; texto: string | null }): string {
  if (tipo === "text" && texto) return texto;
  const etiqueta = ETIQUETA_TIPO[tipo] ?? NO_COMPATIBLE;
  return texto ? `${etiqueta} ${texto}` : etiqueta;
}

/** El extracto que guarda la base para la lista: el texto, o el tipo entre corchetes si no lo hay. */
export function etiquetaUltimoMensajeDeRed(extracto: string | null): string {
  if (!extracto) return "Sin mensajes todavía";
  const tipo = /^\[([a-z_]+)\]$/.exec(extracto)?.[1];
  return tipo ? textoDeMensajeDeRed({ tipo, texto: null }) : extracto;
}

export function etiquetaVentanaDeRed(red: Red, ventana: EstadoVentana): string {
  const nombre = NOMBRE_DE_RED[red];
  return ventana.abierta
    ? `Puedes responder durante ${duracionCorta(ventana.restanteMs)} más (ventana de 24 horas de ${nombre}).`
    : `La ventana de 24 horas cerró. ${nombre} solo permite responder dentro de las 24 horas siguientes al último mensaje del cliente; cuando te vuelva a escribir podrás contestar.`;
}

/** La que su tienda soltó desde «Mis redes». No es un fallo: lo que ya estaba escrito se queda. */
export const yaNoEstaConectada = (red: Red): string =>
  `Tu ${NOMBRE_DE_RED[red]} ya no está conectado a VICINO. Puedes leer esta conversación, pero no contestarla aquí.`;

export type MotivoDeMeta = "ventana" | "persona" | "otra_app" | "permiso" | "ritmo" | "temporal" | "sancion" | "otro";

/** Codigos y subcodigos de Meta. El subcodigo importa: 10 y 100 solos juntan causas distintas. */
const MOTIVOS: ReadonlyMap<number, MotivoDeMeta> = new Map<number, MotivoDeMeta>([
  [2534022, "ventana"], [2018278, "ventana"], [2018065, "ventana"],
  [551, "persona"], [1545041, "persona"], [2018108, "persona"], [2018001, "persona"], [230, "persona"],
  [2018300, "otra_app"], [2534037, "otra_app"],
  [0, "permiso"], [3, "permiso"], [10, "permiso"], [190, "permiso"], [2018028, "permiso"],
  [4, "ritmo"], [17, "ritmo"], [32, "ritmo"], [341, "ritmo"], [613, "ritmo"], [2534040, "ritmo"],
  // Los de una página, los de Instagram y los de Messenger (docs/graph-api/overview/rate-limiting, 23-dic-2026).
  // El último es el de una cuenta de WhatsApp, que también se revisa cada día.
  [80001, "ritmo"], [80002, "ritmo"], [80006, "ritmo"], [80007, "ritmo"],
  [1, "temporal"], [2, "temporal"], [1200, "temporal"],
  [368, "sancion"],
]);

export function motivoDeMeta(codigo: number | null): MotivoDeMeta {
  if (codigo === null) return "otro";
  return MOTIVOS.get(codigo) ?? (codigo >= 200 && codigo <= 299 ? "permiso" : "otro");
}

/**
 * Dos rechazos de Instagram que llegan con el numero de un permiso que falta (200 y 10) y sin un
 * subcodigo que los distinga: solo se reconocen por el texto de Meta, que se mira para esto y nada mas
 * (documentation/instagram-platform/instagram-api-with-unified-login/eligibility-and-troubleshooting,
 * 23-dic-2026).
 */
const POR_SU_TEXTO: ReadonlyArray<readonly [texto: RegExp, codigo: number]> = [
  [/disabled access to Instagram Direct Messaging/i, CODIGO_MENSAJES_APAGADOS],
  [/account type is not business or creator/i, CODIGO_CUENTA_PERSONAL],
];

/** El codigo propio de ese rechazo, o null si es otro. En las demas redes esas palabras no dicen nada de la cuenta. */
export const codigoPorElTexto = (red: Red | "whatsapp", texto: string): number | null =>
  red === "instagram" ? (POR_SU_TEXTO.find(([este]) => este.test(texto))?.[1] ?? null) : null;

/**
 * Por que no salio un mensaje, dicho para la persona. Es lo UNICO de un fallo que
 * llega al navegador: el detalle de Meta se queda en la base y en Sentry.
 */
export function mensajeParaUsuarioDeRed(red: Red, codigo: number | null): string {
  const nombre = NOMBRE_DE_RED[red];
  if (codigo === CODIGO_SIN_CONFIGURAR) return `Contestar por ${nombre} aún no está configurado en el servidor. Avisa al equipo de VICINO.`;
  if (codigo === CODIGO_RESPUESTA_INESPERADA) return "No se pudo enviar por un error interno de VICINO. Avisa al equipo.";
  if (codigo === CODIGO_HAY_QUE_RECONECTAR) return `Hay que volver a conectar tu ${nombre}. Hazlo en Mis redes.`;
  if (codigo === CODIGO_LLAVE_EN_DUDA) return `${nombre} no reconoció tu conexión esta vez. Intenta de nuevo en un momento.`;
  if (codigo === CODIGO_MENSAJES_APAGADOS) return `${nombre} tiene apagado el acceso a mensajes de tu cuenta. En Mis redes te decimos cómo prenderlo.`;
  if (codigo === CODIGO_CUENTA_PERSONAL) return `Tu ${nombre} es personal. Cámbialo a cuenta profesional en su app y vuelve a conectarlo en Mis redes.`;
  switch (motivoDeMeta(codigo)) {
    case "ventana":
      return `Pasaron más de 24 horas desde el último mensaje del cliente; ${nombre} ya no permite responder.`;
    case "persona":
      return `${nombre} no puede entregarle mensajes a esa persona: quizá te bloqueó o cerró su cuenta.`;
    case "otra_app":
      return `Otra herramienta conectada a tu cuenta está atendiendo esta conversación. Contesta desde ahí o desde ${nombre}.`;
    case "permiso":
      return `VICINO no tiene permiso para contestar en tu cuenta de ${nombre}. Avisa al equipo de VICINO.`;
    case "ritmo":
      return "Se mandaron demasiados mensajes en poco tiempo. Espera un momento e intenta de nuevo.";
    case "temporal":
      return `${nombre} tuvo un problema temporal. Intenta de nuevo en un momento.`;
    case "sancion":
      return `Meta frenó por un tiempo los mensajes de tu cuenta. Revisa los avisos en ${nombre}.`;
    case "otro":
      return codigo === null
        ? `No hubo respuesta de ${nombre}. Intenta de nuevo en un momento.`
        : `${nombre} no aceptó el mensaje (código ${codigo}).`;
  }
}
