/**
 * Segundo factor (TOTP) de los admins: lo que decide la pantalla, sin React
 * ni red, para poder probarlo (segundo-factor.test.ts).
 *
 * POR QUE EXISTE. El panel de métricas de producto exige una sesión aal2
 * (lib/metricas/read-report.server.ts y la RPC obtener_metricas_admin), pero
 * la app no tenía ninguna pantalla para inscribir ni usar un segundo factor:
 * con correo y contraseña la sesión se queda en aal1 y ningún admin podía ver
 * el panel. La pantalla vive en app/admin/segundo-factor; el TOTP lo valida
 * Supabase, aquí no se calcula ningún código. También lo piden las acciones
 * delicadas del panel (lib/admin/exigir-segundo-factor.ts).
 *
 * NADA DE AQUÍ VE LA CLAVE NI EL CÓDIGO PARA MANDARLOS A NINGÚN SITIO: los
 * fallos se quedan con un motivo y un código de error de GoTrue saneado, nunca
 * con el mensaje del error.
 */
import { esTope } from "@/lib/auth/con-tope";

/**
 * La página que pinta el panel de métricas de producto: a donde se vuelve con
 * la sesión ya verificada. Es enlaceEstadisticas("general") escrito a mano para
 * no llevar el catálogo de estadísticas al navegador; segundo-factor.test.ts
 * comprueba que coinciden y app/admin/segundo-factor/destino.test.ts, que esa
 * página tiene el panel.
 */
export const RUTA_METRICAS_PRODUCTO = "/admin/estadisticas?seccion=general";

/**
 * Las páginas con acciones que piden el segundo factor, por el nombre con que
 * se pide la vuelta: /admin/segundo-factor?volver=usuarios. La lista es cerrada
 * y la dirección nunca lleva una ruta: nadie puede preparar un enlace que mande
 * a otro sitio a quien acaba de verificarse.
 */
export const VUELTAS_AL_PANEL = {
  usuarios: "/admin/users",
  disputas: "/admin/disputes",
  "usuarios-reportados": "/admin/moderation/users",
  denuncias: "/admin/moderation/critical",
  "contenido-oculto": "/admin/moderation/hidden",
} as const;

export type VueltaAlPanel = keyof typeof VUELTAS_AL_PANEL;

/** A dónde se vuelve. Sin nombre, o con uno que no está en la lista, a las métricas de producto. */
export function rutaDeVuelta(volver: unknown): string {
  return typeof volver === "string" && Object.hasOwn(VUELTAS_AL_PANEL, volver)
    ? VUELTAS_AL_PANEL[volver as VueltaAlPanel]
    : RUTA_METRICAS_PRODUCTO;
}

/** TOTP de Supabase: seis dígitos cada 30 segundos. No es el largo del código
 *  del correo (lib/auth/otp-formato.ts), que depende de otra configuración. */
export const LARGO_CODIGO_TOTP = 6;

/**
 * Lo que dura una sesión nueva sin escribir el código, en una cuenta que ya
 * tiene segundo factor. No lo decide la app: es el ajuste «Limit duration of
 * AAL1 sessions» de Supabase (Authentication → Multi-Factor), encendido y con
 * plazo fijo. Si se apaga, sobran las frases de las dos pantallas que lo cuentan.
 */
export const MINUTOS_SIN_CODIGO = 15;

/** Lo que esta pantalla lee de un factor de supabase-js (`Factor`). */
export interface FactorMfa {
  id: string;
  factor_type: string;
  status: string;
  friendly_name?: string | null;
  created_at?: string | null;
}

export type Pantalla =
  /** La sesión ya es aal2: no hay nada que pedir. */
  | { tipo: "verificada" }
  /** Hay al menos un TOTP verificado: se pide el código para subir a aal2. */
  | { tipo: "reto"; factores: FactorMfa[] }
  /** No hay TOTP verificado: se inscribe uno, quitando antes los colgados. */
  | { tipo: "inscripcion"; colgados: string[] }
  /**
   * Hay otro factor verificado que no es TOTP. Supabase exige aal2 para
   * inscribir un factor nuevo si ya hay uno verificado, y esta pantalla solo
   * sabe retar TOTP: no hay camino desde aquí.
   */
  | { tipo: "otro_factor" };

const esTotp = (factor: FactorMfa) => factor.factor_type === "totp";
const esVerificado = (factor: FactorMfa) => factor.status === "verified";

function instante(factor: FactorMfa): number {
  const ms = Date.parse(factor.created_at ?? "");
  return Number.isFinite(ms) ? ms : 0;
}

/** Los TOTP que ya sirven, el más reciente primero: es el que se ofrece por defecto. */
export function totpVerificados(factores: readonly FactorMfa[] | null | undefined): FactorMfa[] {
  return (factores ?? []).filter((f) => esTotp(f) && esVerificado(f)).sort((a, b) => instante(b) - instante(a));
}

/**
 * Qué pantalla toca según los factores de la cuenta (`listFactors().all`) y
 * el nivel de la sesión (`getAuthenticatorAssuranceLevel().currentLevel`).
 *
 * Se usa `all` y no `totp` a propósito: en supabase-js los grupos por tipo
 * solo traen los factores verificados, y aquí hacen falta también los
 * colgados para quitarlos antes de inscribir otro.
 */
export function decidirPantalla(factores: readonly FactorMfa[] | null | undefined, nivel: string | null | undefined): Pantalla {
  if (nivel === "aal2") return { tipo: "verificada" };
  const lista = factores ?? [];
  const listos = totpVerificados(lista);
  if (listos.length > 0) return { tipo: "reto", factores: listos };
  if (lista.some(esVerificado)) return { tipo: "otro_factor" };
  return { tipo: "inscripcion", colgados: lista.filter((f) => esTotp(f) && !esVerificado(f)).map((f) => f.id) };
}

/**
 * Deja solo dígitos y los seis primeros.
 *
 * Lo que se pega casi nunca es "123456": es "123 456", el código con un salto
 * de línea detrás, o la frase entera. NFKC convierte los dígitos de ancho
 * completo (teclados japonés y chino) en dígitos normales.
 */
export function limpiarCodigo(entrada: string): string {
  return entrada.normalize("NFKC").replace(/[^0-9]/g, "").slice(0, LARGO_CODIGO_TOTP);
}

/** Exactamente seis dígitos ASCII: lo único que se manda a Supabase. */
export function codigoCompleto(codigo: string): boolean {
  return new RegExp(`^[0-9]{${LARGO_CODIGO_TOTP}}$`).test(codigo);
}

// ------------------------------------------------------------------- QR

const PREFIJO_SVG = /^data:image\/svg\+xml((?:;[^,;]*)*),/i;
const BASE64_SVG = /^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+={0,2}$/;
const ETIQUETA_SVG = /<svg\b[^>]*>/i;

/** El SVG de dentro de un data URL sin base64, codificado o no. */
function svgDeDataUrl(qr: string): string | null {
  const prefijo = PREFIJO_SVG.exec(qr);
  if (!prefijo) return null;
  const cuerpo = qr.slice(prefijo[0].length);
  if (cuerpo.trimStart().startsWith("<")) return cuerpo;
  try {
    return decodeURIComponent(cuerpo);
  } catch {
    return null;
  }
}

/** viewBox a partir de width/height para que el QR escale nítido a cualquier tamaño. */
function conViewBox(etiqueta: string): string {
  if (/\sviewBox\s*=/i.test(etiqueta)) return etiqueta;
  const ancho = /\swidth\s*=\s*"(\d+(?:\.\d+)?)"/i.exec(etiqueta)?.[1];
  const alto = /\sheight\s*=\s*"(\d+(?:\.\d+)?)"/i.exec(etiqueta)?.[1];
  if (!ancho || !alto) return etiqueta;
  return etiqueta.replace(/^<svg\b/i, `<svg viewBox="0 0 ${ancho} ${alto}"`);
}

/**
 * El QR de `enroll` listo para un <img>, o null si no es un SVG.
 *
 * supabase-js lo entrega como `data:image/svg+xml;utf-8,<svg…>`, con el SVG
 * SIN codificar; la API de Auth a pelo lo da como SVG suelto. Se aceptan los
 * dos y se devuelve siempre codificado: un '#' sin codificar se leería como
 * el inicio de un fragmento y cortaría la imagen. Solo sale un data URL de
 * SVG, nunca una URL de red, así que el <img> no pide nada a nadie.
 *
 * Además se le pinta un fondo blanco DENTRO de la imagen. GoTrue (goqrsvg)
 * dibuja los módulos negros y blancos pero deja el margen sin pintar: en modo
 * oscuro ese margen se vería negro y el QR no se podría escanear.
 */
export function qrComoDataUrl(qr: unknown): string | null {
  if (typeof qr !== "string") return null;
  const texto = qr.trim();
  if (BASE64_SVG.test(texto)) return texto;
  const svg = (texto.startsWith("<") ? texto : svgDeDataUrl(texto))?.trim();
  if (!svg) return null;
  const etiqueta = ETIQUETA_SVG.exec(svg);
  if (!etiqueta) return null;
  const apertura = conViewBox(etiqueta[0]);
  // Una etiqueta <svg/> que se cierra sola no tiene dónde meter el fondo.
  const fondo = apertura.endsWith("/>") ? "" : '<rect width="100%" height="100%" fill="white"/>';
  const conFondo = svg.slice(0, etiqueta.index) + apertura + fondo + svg.slice(etiqueta.index + etiqueta[0].length);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(conFondo)}`;
}

// ------------------------------------------------------- clave y nombres

/**
 * La clave de `enroll` en mayúsculas y sin espacios, o null si no parece una
 * clave TOTP en base32. GoTrue la da de 32 caracteres; se acepta un margen.
 */
export function claveNormalizada(clave: unknown): string | null {
  if (typeof clave !== "string") return null;
  const limpia = clave.replace(/\s+/g, "").toUpperCase();
  return /^[A-Z2-7]{16,128}=*$/.test(limpia) ? limpia : null;
}

/**
 * El enlace otpauth:// de `enroll`, para abrir la app de autenticación desde
 * el mismo teléfono (ahí no hay QR que escanear). Solo se acepta un
 * otpauth://totp/ sin espacios ni comillas: es un href.
 */
export function enlaceOtpauth(uri: unknown): string | null {
  if (typeof uri !== "string") return null;
  return /^otpauth:\/\/totp\/[^\s"'<>`]+$/.test(uri) ? uri : null;
}

/** La clave en bloques de cuatro, para teclearla a mano en la app. */
export function agruparClave(secreto: string): string {
  return secreto.replace(/\s+/g, "").replace(/(.{4})(?=.)/g, "$1 ");
}

/**
 * Nombre del factor nuevo. Supabase rechaza un nombre que la cuenta ya tenga
 * (mfa_factor_name_conflict), así que lleva la hora al segundo, en UTC para
 * que no dependa del reloj ni del idioma del navegador.
 */
export function nombreDeFactor(fecha: Date): string {
  return `Autenticador ${fecha.toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

/** Cómo se nombra un factor cuando hay que elegir entre varios. */
export function etiquetaDeFactor(factor: FactorMfa, indice: number): string {
  const nombre = factor.friendly_name?.trim();
  return nombre ? nombre : `App de autenticación ${indice + 1}`;
}

// ---------------------------------------------------------------- fallos

export type Etapa = "cargar" | "preparar" | "verificar" | "quitar";

export type Motivo =
  | "formato"
  | "codigo"
  | "vencido"
  | "factor_perdido"
  | "limite"
  | "red"
  | "ip"
  | "sesion"
  | "tope"
  | "no_disponible"
  | "demasiados"
  | "otro_factor"
  | "rechazado"
  | "desconocido";

export interface Fallo {
  motivo: Motivo;
  /** Para la persona: en español y sin detalles internos. */
  mensaje: string;
  /** Si merece un aviso a Sentry. Los errores de la persona no. */
  reportar: boolean;
  /** Código de error de GoTrue, solo si es un identificador limpio. */
  codigo?: string;
  /** Estado HTTP de la respuesta, si lo hubo. */
  estado?: number;
}

const SESION_PERDIDA = new Set([
  "session_not_found",
  "session_expired",
  "refresh_token_not_found",
  "refresh_token_already_used",
  "bad_jwt",
  "no_authorization",
  "user_not_found",
]);

const POR_CODIGO: ReadonlyMap<string, Motivo> = new Map<string, Motivo>([
  ["mfa_verification_failed", "codigo"],
  ["mfa_challenge_expired", "vencido"],
  ["mfa_factor_not_found", "factor_perdido"],
  ["mfa_ip_address_mismatch", "ip"],
  ["mfa_totp_enroll_not_enabled", "no_disponible"],
  ["mfa_totp_verify_not_enabled", "no_disponible"],
  ["too_many_enrolled_mfa_factors", "demasiados"],
  ["insufficient_aal", "otro_factor"],
  ["mfa_verification_rejected", "rechazado"],
]);

const REPORTABLES: ReadonlySet<Motivo> = new Set(["no_disponible", "demasiados", "otro_factor", "desconocido"]);

/** Los tres campos que importan de un AuthError, leídos sin fiarse de su forma. */
function camposDeError(error: unknown): { nombre?: string; codigo?: string; estado?: number } {
  if (typeof error !== "object" || error === null) return {};
  const { name, code, status } = error as { name?: unknown; code?: unknown; status?: unknown };
  return {
    nombre: typeof name === "string" ? name : undefined,
    codigo: typeof code === "string" ? code : undefined,
    estado: typeof status === "number" && Number.isInteger(status) ? status : undefined,
  };
}

function motivoDe(error: unknown): Motivo {
  if (esTope(error)) return "tope";
  const { nombre, codigo, estado } = camposDeError(error);
  if (nombre === "AuthSessionMissingError" || (codigo !== undefined && SESION_PERDIDA.has(codigo))) return "sesion";
  if (estado === 429 || codigo === "over_request_rate_limit") return "limite";
  if (nombre === "AuthRetryableFetchError") return "red";
  return (codigo === undefined ? undefined : POR_CODIGO.get(codigo)) ?? "desconocido";
}

const DESCONOCIDO: Readonly<Record<Etapa, string>> = {
  cargar: "No pudimos comprobar tu verificación. Intenta de nuevo.",
  preparar: "No pudimos preparar la inscripción. Intenta de nuevo.",
  verificar: "No pudimos verificar el código. Intenta de nuevo.",
  quitar: "No pudimos quitar tu segundo factor. Intenta de nuevo.",
};

function mensajeDe(motivo: Motivo, etapa: Etapa): string {
  switch (motivo) {
    case "formato":
      return "Escribe los 6 dígitos que muestra tu app.";
    case "codigo":
      return "El código no es correcto. Escribe el que muestra tu app ahora; si sigue fallando, revisa que la hora de tu teléfono sea automática.";
    case "vencido":
      return "El código venció. Escribe el que muestra tu app ahora.";
    case "factor_perdido":
      return etapa === "verificar"
        ? "Este código QR ya no es válido. Empieza de nuevo para generar otro."
        : DESCONOCIDO[etapa];
    case "limite":
      return "Demasiados intentos. Espera un minuto y vuelve a intentarlo.";
    case "red":
      return "No pudimos conectar. Revisa tu conexión e intenta de nuevo.";
    case "ip":
      return "Tu conexión cambió durante la verificación. Escribe el código de nuevo.";
    case "sesion":
      return "Tu sesión terminó. Vuelve a iniciar sesión para continuar.";
    case "tope":
      return "Tardó demasiado. Revisa tu conexión e intenta de nuevo.";
    case "no_disponible":
      return "La verificación con app de autenticación no está disponible por ahora. Avísale al equipo técnico.";
    case "demasiados":
      return "Tu cuenta tiene demasiados factores registrados. Pide al equipo técnico que los revise.";
    case "otro_factor":
      return etapa === "quitar" ? DESCONOCIDO.quitar : "Tu cuenta ya tiene otro segundo factor. Pide al equipo técnico que lo revise.";
    case "rechazado":
      return "La verificación fue rechazada. Espera un momento e intenta de nuevo.";
    case "desconocido":
      return DESCONOCIDO[etapa];
  }
}

/** Un fallo de Supabase (o una excepción) convertido en algo que se puede enseñar. */
export function falloDeError(error: unknown, etapa: Etapa): Fallo {
  const motivo = motivoDe(error);
  const { codigo, estado } = camposDeError(error);
  return {
    motivo,
    mensaje: mensajeDe(motivo, etapa),
    reportar: REPORTABLES.has(motivo),
    // Un código de GoTrue es un identificador; cualquier otra cosa no se copia.
    codigo: codigo === undefined ? undefined : /^[a-z0-9_]{1,64}$/.test(codigo) ? codigo : "otro",
    estado: estado !== undefined && estado >= 0 && estado < 1000 ? estado : undefined,
  };
}

/** El código no tiene seis dígitos: se dice sin preguntarle a Supabase. */
export function falloDeFormato(): Fallo {
  return { motivo: "formato", mensaje: mensajeDe("formato", "verificar"), reportar: false };
}

/** Etiquetas de Sentry: un conjunto fijo de campos cortos, nunca el mensaje. */
export function etiquetasDeFallo(etapa: Etapa, fallo: Fallo): Record<string, string> {
  return {
    pantalla: "segundo-factor",
    etapa,
    motivo: fallo.motivo,
    codigo: fallo.codigo ?? "sin_codigo",
    estado: fallo.estado === undefined ? "sin_estado" : String(fallo.estado),
  };
}
