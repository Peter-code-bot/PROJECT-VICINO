/**
 * Decide si el texto de un error se le puede enseñar a la persona.
 *
 * Nuestras funciones y disparadores contestan a proposito con frases en
 * español y con unos pocos codigos ("Demasiados mensajes seguidos..."): esas
 * se respetan. Lo que escriben Postgres, PostgREST, Auth, Storage o el
 * navegador se cambia por el generico de cada accion, y el detalle va a Sentry.
 *
 * Modulo puro: lo usan acciones de servidor y componentes de cliente, asi que
 * quien llama pone como se reporta.
 */
import { esFalloDeRed } from "../net/fallo-de-red";
import { redactarValoresDeFila } from "../observability/saneo-postgres";

export interface ErrorDeBase {
  code?: string | null;
  message?: string | null;
  details?: string | null;
}

/** Un mensaje "del motor" nombra objetos del esquema o es ingles de Postgres/PostgREST. */
const HUELLAS_DEL_MOTOR = [
  /violates/i,
  /constraint/i,
  /permission denied/i,
  /does not exist/i,
  /duplicate key/i,
  /invalid input syntax/i,
  /null value in column/i,
  /could not find/i,
  /schema cache/i,
  /syntax error/i,
  /operator does not exist/i,
  /function .* is not unique/i,
];

function pareceDelMotor(mensaje: string): boolean {
  return HUELLAS_DEL_MOTOR.some((re) => re.test(mensaje));
}

export function normalizarError(error: unknown): ErrorDeBase | null {
  if (!error) return null;
  if (typeof error === "string") return { message: error };
  if (error instanceof Error) {
    const conCodigo = error as Error & { code?: unknown };
    return {
      code: typeof conCodigo.code === "string" ? conCodigo.code : null,
      message: error.message,
    };
  }
  if (typeof error === "object") {
    const o = error as Record<string, unknown>;
    return {
      code: typeof o.code === "string" ? o.code : null,
      message: typeof o.message === "string" ? o.message : null,
      details: typeof o.details === "string" ? o.details : null,
    };
  }
  return null;
}

/** Los codigos con los que nuestras funciones contestan a proposito. El motor tambien usa varios. */
const CODIGO_NUESTRO = /^(?:42501|22023|23505|23514|P0001|P0002|PT\d{3})$/;

/** "chats: ...", "TypeError: ...": una nota para quien lee los registros. */
const PREFIJO_TECNICO = /^[\w-]+:\s/;

// \b solo entiende ASCII y partiria "sesión". Tampoco se mira atras en la expresion:
// la app admite iOS 15, y su Safari falla al cargar el modulo.
const algunaDe = (palabras: string) =>
  new RegExp(`(?:^|[^\\p{L}\\p{N}_])(?:${palabras})(?![\\p{L}\\p{N}_])`, "iu");

const EN_ESPANOL = algunaDe(
  "el|la|los|las|un|una|de|del|al|tu|tus|te|se|que|ya|no|es|en|con|sin|por|para|est[aá]|est[ae]|es[aeo]|sesi[oó]n|" +
    "entre|c[oó]mo|elige|m[aá]ximo|inv[aá]lid[oa]s?|demasiad[oa]s?|faltan?|puedes?",
);
const EN_INGLES = algunaDe(
  "the|an|is|are|was|be|been|to|of|in|on|for|from|with|and|or|not|must|cannot|failed|returned|found|invalid|query|rows?",
);

export function esTextoNuestro(mensaje: string): boolean {
  return (
    mensaje !== "" &&
    !pareceDelMotor(mensaje) &&
    !PREFIJO_TECNICO.test(mensaje) &&
    EN_ESPANOL.test(mensaje) &&
    !EN_INGLES.test(mensaje)
  );
}

const CORREO = /[^\s"'<>(),;:=]+@[^\s"'<>(),;:=]+/g;

function limpiarTexto(texto: string): string {
  return redactarValoresDeFila(texto).replace(CORREO, "[correo]");
}

function limpiarCampos(objeto: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(objeto).map(([clave, valor]) => [clave, typeof valor === "string" ? limpiarTexto(valor) : valor]),
  );
}

/** Una copia sin lo que la base repite de la persona: la fila, la llave o su correo. */
function sinDatosDeLaPersona(error: unknown): unknown {
  if (typeof error === "string") return limpiarTexto(error);
  if (typeof error !== "object" || error === null) return error;
  if (!(error instanceof Error)) return limpiarCampos(error);
  const copia = Object.assign(new Error(limpiarTexto(error.message)), limpiarCampos(error));
  copia.name = error.name;
  if (error.stack) copia.stack = limpiarTexto(error.stack);
  return copia;
}

/** El telefono se quedo sin red. supabase-js lo devuelve como objeto: "TypeError: Failed to fetch". */
function seCortoLaRed(error: unknown, mensaje: string): boolean {
  return esFalloDeRed(error) || esFalloDeRed(new Error(mensaje.replace(PREFIJO_TECNICO, "")));
}

/**
 * El texto para la persona: el nuestro si lo es; si no, `generico`. Solo en ese
 * caso llama a `reportar`: un texto nuestro es una respuesta, no un fallo, y
 * que el telefono pierda la red tampoco lo es.
 */
export function traducirError(error: unknown, generico: string, reportar?: (limpio: unknown) => void): string {
  const { code, message } = normalizarError(error) ?? {};
  const mensaje = (message ?? "").trim();
  // Sin codigo llegan los errores que lanza la propia app.
  if ((!code || CODIGO_NUESTRO.test(code)) && esTextoNuestro(mensaje)) return mensaje;
  if (error && !seCortoLaRed(error, mensaje)) reportar?.(sinDatosDeLaPersona(error));
  return generico;
}
