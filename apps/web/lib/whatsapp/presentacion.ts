/**
 * Lo que comparten servidor y cliente de la bandeja SIN dependencias de
 * servidor: constantes, etiquetas y la traduccion de codigos de Meta a frases.
 * Es el unico modulo de lib/whatsapp que un componente de cliente puede
 * importar; graph.ts y config.ts llevan `server-only`.
 */
import { cleanDisplayName } from "@vicino/shared";

import { motivoDeMeta } from "@/lib/redes/clasificar";

/** El wa_id de Meta son digitos con lada y sin "+"; para la persona se muestra con "+". */
export function numeroLegible(waId: string): string {
  return `+${waId}`;
}

/** Con que se reconoce a un cliente. Quien escribe con su nombre de usuario no ensena su numero. */
export interface ClienteDeWhatsApp {
  nombre_perfil: string | null;
  wa_id: string | null;
  /** Falta en la base de antes de 20261227000700. */
  usuario_perfil?: string | null;
}

export function nombreDeCliente({ nombre_perfil, wa_id, usuario_perfil }: ClienteDeWhatsApp): string {
  if (nombre_perfil) return cleanDisplayName(nombre_perfil);
  if (wa_id) return numeroLegible(wa_id);
  return usuario_perfil ? `@${usuario_perfil}` : "Cliente de WhatsApp";
}

/** Lo que va debajo del nombre: su numero o, si no lo ensena, su nombre de usuario. */
export function usuarioONumero({ nombre_perfil, wa_id, usuario_perfil }: ClienteDeWhatsApp): string {
  if (wa_id) return numeroLegible(wa_id);
  // Sin nombre de perfil, el nombre de usuario ya va arriba.
  return nombre_perfil && usuario_perfil ? `@${usuario_perfil}` : "Sin número visible";
}

/** Tamano maximo de un aviso de Meta: lo documenta Meta (3 MB). La ruta y el RPC aplican el mismo tope. */
export const LIMITE_CUERPO_WEBHOOK_BYTES = 3 * 1024 * 1024;

/** Largo maximo de un texto de WhatsApp (text.body), segun la referencia de Meta. */
export const TEXTO_MAXIMO_WHATSAPP = 4096;

/** Codigos PROPIOS (no son de Meta) que se guardan en error_codigo de un envio fallido. */
export const CODIGO_SIN_CONFIGURAR = -1;
export const CODIGO_RESPUESTA_INESPERADA = -2;
/** Una cuenta que conecto el vendedor se quedo sin llave: Meta la rechazo, o el la quito en Meta. */
export const CODIGO_HAY_QUE_RECONECTAR = -3;
/** Meta rechazo la llave de una tienda, pero no basta para darla por perdida. */
export const CODIGO_LLAVE_EN_DUDA = -4;
/** El Instagram de una tienda no deja que otras apps lean sus mensajes: se prende en la app de Instagram. */
export const CODIGO_MENSAJES_APAGADOS = -5;
/** El Instagram de una tienda es una cuenta personal, y Meta solo da los mensajes de las profesionales. */
export const CODIGO_CUENTA_PERSONAL = -6;

const ETIQUETA_TIPO: Record<string, string> = {
  image: "[Imagen]",
  audio: "[Audio]",
  video: "[Video]",
  document: "[Documento]",
  sticker: "[Sticker]",
  location: "[Ubicación]",
  contacts: "[Contacto]",
  reaction: "[Reacción]",
  order: "[Pedido]",
  system: "[Aviso de WhatsApp]",
  interactive: "[Respuesta a botón]",
  button: "[Respuesta a botón]",
  unsupported: "[Mensaje no compatible con la bandeja]",
  unknown: "[Mensaje no compatible con la bandeja]",
};

/** Texto que se pinta de un mensaje: el suyo, o el tipo cuando no trae texto. */
export function textoDeMensaje(m: { tipo: string; texto: string | null; eliminado_at?: string | null }): string {
  if (m.eliminado_at) return "Se eliminó este mensaje";
  if (m.texto) return m.tipo === "text" ? m.texto : `${ETIQUETA_TIPO[m.tipo] ?? "[Adjunto]"} ${m.texto}`;
  return ETIQUETA_TIPO[m.tipo] ?? "[Adjunto]";
}

const RE_TIPO_ENTRE_CORCHETES = /^\[([a-z]+)\]$/;

/**
 * El extracto que guarda la base para la lista (ultimo_mensaje_texto) lleva el
 * tipo de Meta en ingles entre corchetes cuando no hay texto ("[image]"); aqui
 * se traduce para que la lista y el hilo digan lo mismo.
 */
export function etiquetaUltimoMensaje(texto: string | null | undefined): string {
  if (!texto) return "Sin mensajes todavía";
  const tipo = RE_TIPO_ENTRE_CORCHETES.exec(texto)?.[1];
  if (!tipo) return texto;
  return ETIQUETA_TIPO[tipo] ?? "[Adjunto]";
}

/**
 * Que le decimos a la persona segun el codigo de Meta (que quiere decir cada uno
 * esta en lib/redes/clasificar.ts) o nuestro. Es lo UNICO que llega al navegador de
 * un envio fallido: el detalle crudo (ingles, fbtrace) se queda en la base y en
 * Sentry.
 */
export function mensajeParaUsuario(codigo: number | null | undefined): string {
  switch (codigo) {
    case CODIGO_SIN_CONFIGURAR:
      return "El envío por WhatsApp aún no está configurado en el servidor. Avisa al equipo de VICINO.";
    case CODIGO_RESPUESTA_INESPERADA:
      return "No se pudo enviar por un error interno de VICINO. Avisa al equipo.";
    case CODIGO_HAY_QUE_RECONECTAR:
      // Como el aviso de arriba de Mensajes: si esa tienda todavia puede conectar, lo sabe «Mis redes».
      return "Tu WhatsApp dejó de funcionar en VICINO. En Mis redes te decimos qué hacer.";
    case CODIGO_LLAVE_EN_DUDA:
      return "WhatsApp no reconoció tu conexión esta vez. Intenta de nuevo en un momento.";
    case null:
    case undefined:
      return "No hubo respuesta de WhatsApp. Revisa tu conexión e intenta de nuevo.";
  }
  switch (motivoDeMeta(codigo)) {
    case "ventana":
      return "Pasaron más de 24 horas desde el último mensaje del cliente; WhatsApp ya no permite responder con texto libre.";
    case "fuera_de_la_prueba":
      return "Ese número no está en la lista de destinatarios de prueba de Meta (el número de prueba solo escribe a números autorizados).";
    case "sin_whatsapp":
      return "WhatsApp no pudo entregar el mensaje: el número no tiene WhatsApp o usa una versión muy antigua.";
    case "sin_su_numero":
      return "WhatsApp no permite mandar este mensaje a un cliente que no muestra su número.";
    case "su_pais":
      return "WhatsApp no permite que tu negocio le escriba a personas del país de este cliente. Contáctalo por otro medio.";
    case "muy_seguido":
      return "WhatsApp limita a un mensaje cada pocos segundos por cliente. Espera un momento e intenta de nuevo.";
    case "ritmo":
      return "WhatsApp está limitando los envíos de este número en este momento. Intenta en un momento.";
    case "calidad":
      return "WhatsApp frenó este envío por sus límites de calidad. Intenta más tarde.";
    case "su_propio_numero":
      return "No puedes escribirte a tu propio número de WhatsApp.";
    case "sancion":
      return "La cuenta de WhatsApp Business está restringida por Meta. Revisa WhatsApp Manager.";
    case "cobro":
      return "Meta reporta un problema con el método de pago de la cuenta de WhatsApp Business.";
    case "sin_cuenta":
      return "Tu WhatsApp no está conectado con Meta en este momento. Espera unos minutos e intenta de nuevo; si sigue igual, avisa al equipo de VICINO.";
    case "sin_nombre":
      return "El nombre que muestra tu número de WhatsApp no está aprobado por Meta. Cámbialo en WhatsApp Manager.";
    case "llave":
      return "El token de acceso de WhatsApp expiró o no es válido. Hay que renovarlo en Meta.";
    case "permiso":
      return "La app de Meta no tiene permiso para enviar con este número (falta whatsapp_business_messaging).";
    case "dato":
      return "Meta rechazó la solicitud por un dato inválido.";
    case "temporal":
      return "WhatsApp tuvo un error temporal. Intenta de nuevo en un momento.";
    default:
      return `WhatsApp no aceptó el mensaje (código ${codigo}).`;
  }
}

export const MENSAJE_DEMASIADO_LARGO = "El mensaje es demasiado largo. Divídelo en dos.";

/** El que su tienda solto desde «Mis redes». No es un fallo: lo que ya estaba escrito se queda. */
export const YA_NO_ESTA_CONECTADO =
  "Tu WhatsApp ya no está conectado a VICINO. Puedes leer esta conversación, pero no contestarla aquí.";

/**
 * Para un envio que no se pudo CONFIRMAR (red, tiempo agotado, falla de Meta). Si
 * llego, el aviso de Meta lo confirma y esta frase se quita sola; no promete una
 * palomita porque ese aviso puede no llegar.
 */
export const MENSAJE_SIN_CONFIRMAR =
  "Sin confirmar: el mensaje puede haber llegado. Si lo mandas otra vez, tu cliente podría recibirlo dos veces.";
