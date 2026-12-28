/**
 * Traduce los errores de la base (RPC de comunidades) a un mensaje legible.
 *
 * Las RPC de comunidades lanzan con cuatro ERRCODE fijos y con un texto ya
 * pensado para la persona ("Llegaste al limite de 10 solicitudes en 24
 * horas."). Ese texto se respeta cuando es de los nuestros; lo que se
 * reemplaza es lo que sale del MOTOR (un unique_violation crudo, un
 * "permission denied for column ...", un "function ... does not exist"),
 * que nombra tablas y columnas y no le dice nada a nadie.
 *
 * Es el UNICO sitio que sabe de codigos: los componentes reciben un string.
 * Como se reconoce un texto nuestro vive en lib/errores/traducir.ts.
 */
import { esTextoNuestro, normalizarError as normalizar } from "../errores/traducir";

/** Codigos que las RPC usan a proposito (cabecera de cada migracion). */
export const CODIGO_CUOTA = "23514";
export const CODIGO_PERMISO = "42501";
export const CODIGO_NO_EXISTE = "P0002";
export const CODIGO_ARGUMENTO = "22023";
export const CODIGO_DUPLICADO = "23505";
/** Lo que se queria guardar cambio en la base mientras se editaba (PostgREST contesta 409). */
export const CODIGO_CAMBIO = "PT409";

const GENERICO_POR_CODIGO: Record<string, string> = {
  [CODIGO_CUOTA]: "Llegaste a un límite por ahora. Intenta más tarde.",
  [CODIGO_PERMISO]: "No tienes permiso para hacer eso.",
  [CODIGO_NO_EXISTE]: "Eso ya no está disponible.",
  [CODIGO_ARGUMENTO]: "Revisa lo que escribiste e intenta de nuevo.",
  [CODIGO_DUPLICADO]: "Ya existe una comunidad con ese nombre por aquí.",
  [CODIGO_CAMBIO]: "Alguien cambió esto mientras tanto. Vuelve a abrirlo.",
  // PostgREST: la funcion no existe o hay sobrecarga (300). Pasa cuando la
  // migracion no esta aplicada donde apunta el cliente.
  PGRST202: "Esta función todavía no está disponible. Intenta más tarde.",
  PGRST203: "Esta función todavía no está disponible. Intenta más tarde.",
  // Timeout de sentencia.
  "57014": "La operación tardó demasiado. Intenta de nuevo.",
};

export const MENSAJE_GENERICO = "Algo salió mal. Intenta de nuevo.";

/** Cuando la llamada que pide una lista se rompe (sin red, o el servidor cae) en vez de contestar { error }. */
export const MENSAJE_LISTA_SIN_CONEXION = "No se pudo cargar la lista. Revisa tu conexión.";

// Los dos avisos de Administrar cuando se pierde la respuesta. No afirman que
// falló, y no piden recargar: dentro de la app esa pantalla no tiene con qué.

/** Para lo que se puede repetir sin daño: la base contesta lo mismo, o que ya estaba hecho. */
export const MENSAJE_SE_PUEDE_REPETIR =
  "No sabemos si el cambio se hizo. Inténtalo otra vez; no pasa nada si ya estaba hecho.";
/** Crear un enlace sí se duplica: la lista, que se vuelve a pedir sola, dice si ya existe. */
export const MENSAJE_ENLACE_SIN_CONFIRMAR = "No sabemos si el enlace se creó. Revisa la lista antes de crear otro.";

/**
 * Las RPC hablan en ASCII (regla de estilo del SQL) y la persona lee con
 * tildes. Este es el UNICO diccionario: clave = texto exacto que lanza la
 * base, valor = el mismo texto acentuado. Solo entran las frases que cambian;
 * una frase desconocida sale tal cual (nunca se inventa una tilde con un
 * reemplazo por palabra: "Esta comunidad" y "no esta disponible" comparten
 * la palabra y solo una lleva tilde).
 */
const ACENTUADO: Record<string, string> = {
  // Publicar y comentar (20260916140000 y 20261223180000).
  "Alguna imagen no se subio bien. Vuelve a intentarlo.": "Alguna imagen no se subió bien. Vuelve a intentarlo.",
  "Ese envio ya se publico con otro contenido.": "Ese envío ya se publicó con otro contenido.",
  "No se pudo leer la lista de imagenes.": "No se pudo leer la lista de imágenes.",
  // Comunidades para organizadores (20261214120000): enlaces, eventos, fijadas,
  // organizador y miembros. Las frases sin tilde ("Faltan datos.", "El cupo va
  // de 1 a 100000.") no entran: acentuar() las deja pasar tal cual.
  "Alguien mas cambio este evento mientras lo editabas.": "Alguien más cambió este evento mientras lo editabas.",
  "Caducidad invalida: elige 7, 30, 90 o 365 dias.": "Caducidad inválida: elige 7, 30, 90 o 365 días.",
  "El evento no puede ser dentro de mas de un ano.": "El evento no puede ser dentro de más de un año.",
  "El fin debe ser despues del inicio y a lo mas 14 dias despues.":
    "El fin debe ser después del inicio y a lo más 14 días después.",
  "El titulo debe tener entre 3 y 120 caracteres.": "El título debe tener entre 3 y 120 caracteres.",
  "Esa comunidad no tiene dueno.": "Esa comunidad no tiene dueño.",
  "Ese evento esta cancelado.": "Ese evento está cancelado.",
  "Ese evento no esta disponible.": "Ese evento no está disponible.",
  "Ese evento ya paso.": "Ese evento ya pasó.",
  "Este enlace no existe o ya no esta disponible.": "Este enlace no existe o ya no está disponible.",
  "Este enlace ya caduco. Pide uno nuevo a quien te lo compartio.":
    "Este enlace ya caducó. Pide uno nuevo a quien te lo compartió.",
  "Este enlace ya no esta activo. Pide uno nuevo a quien te lo compartio.":
    "Este enlace ya no está activo. Pide uno nuevo a quien te lo compartió.",
  "Este enlace ya se uso todas las veces permitidas. Pide uno nuevo a quien te lo compartio.":
    "Este enlace ya se usó todas las veces permitidas. Pide uno nuevo a quien te lo compartió.",
  "Foto invalida.": "Foto inválida.",
  "La descripcion no puede pasar de 2000 caracteres.": "La descripción no puede pasar de 2000 caracteres.",
  "La direccion no puede pasar de 200 caracteres.": "La dirección no puede pasar de 200 caracteres.",
  "Unete a la comunidad para asistir.": "Únete a la comunidad para asistir.",
  "El mando no se quita desde aqui.": "El mando no se quita desde aquí.",
  // Directorio de comercios (20261217110000).
  "Unete a la comunidad para ver sus comercios.": "Únete a la comunidad para ver sus comercios.",
  "Unete a la comunidad para aparecer en su directorio.": "Únete a la comunidad para aparecer en su directorio.",
  "Esa comunidad es publica: puedes unirte directamente.": "Esa comunidad es pública: puedes unirte directamente.",
  "Esa comunidad no esta disponible.": "Esa comunidad no está disponible.",
  "Esa publicacion es de otra comunidad.": "Esa publicación es de otra comunidad.",
  "Esa publicacion ya no esta disponible.": "Esa publicación ya no está disponible.",
  "Esa solicitud ya no esta pendiente.": "Esa solicitud ya no está pendiente.",
  "Falta la publicacion.": "Falta la publicación.",
  "La descripcion no puede pasar de 300 caracteres.": "La descripción no puede pasar de 300 caracteres.",
  "Necesitas iniciar sesion.": "Necesitas iniciar sesión.",
  "No puedes reaccionar a esa publicacion.": "No puedes reaccionar a esa publicación.",
  "Te uniste a demasiadas comunidades hoy. Intentalo manana.": "Te uniste a demasiadas comunidades hoy. Inténtalo mañana.",
  "Tu cuenta esta suspendida.": "Tu cuenta está suspendida.",
  "Ubicacion invalida.": "Ubicación inválida.",
  "Unete a la comunidad para publicar.": "Únete a la comunidad para publicar.",
  "Unete a la comunidad para reaccionar.": "Únete a la comunidad para reaccionar.",
  "Unete a la comunidad para ver su muro.": "Únete a la comunidad para ver su muro.",
  "Ya existe una comunidad con ese nombre por aqui.": "Ya existe una comunidad con ese nombre por aquí.",
  "Ya tienes una comunidad a menos de 1 km de aqui.": "Ya tienes una comunidad a menos de 1 km de aquí.",
  "Ya tienes otra comunidad a menos de 1 km de ahi.": "Ya tienes otra comunidad a menos de 1 km de ahí.",
};

/** Las frases con un numero dentro (cuotas): la forma es fija, el numero no. */
const ACENTUADO_CON_NUMERO: Array<[RegExp, (m: RegExpMatchArray) => string]> = [
  [
    /^Llegaste al limite de (\d+) ediciones de descripcion en 24 horas\.$/,
    (m) => `Llegaste al límite de ${m[1]} ediciones de descripción en 24 horas.`,
  ],
  [/^Llegaste al limite de (\d+) ([a-z]+) en 24 horas\.$/, (m) => `Llegaste al límite de ${m[1]} ${m[2]} en 24 horas.`],
  [/^Puedes adjuntar hasta (\d+) imagenes\.$/, (m) => `Puedes adjuntar hasta ${m[1]} imágenes.`],
  // Cupo de fundacion (20260916140000). Salia sin tildes en el boton y en el
  // error porque faltaba aqui (hallazgo de la e2e de S07, 27-sep).
  [
    /^Ya fundaste (\d+) comunidades \(limite maximo alcanzado\)\.$/,
    (m) => `Ya fundaste ${m[1]} comunidades (límite máximo alcanzado).`,
  ],
  // Comunidades para organizadores (20261214120000).
  [
    /^Esta comunidad ya creo (\d+) eventos hoy\. Intentalo manana\.$/,
    (m) => `Esta comunidad ya creó ${m[1]} eventos hoy. Inténtalo mañana.`,
  ],
  [
    /^Ya hay (\d+) eventos proximos en esta comunidad\.$/,
    (m) => `Ya hay ${m[1]} eventos próximos en esta comunidad.`,
  ],
  [
    /^Ya se crearon (\d+) enlaces hoy en esta comunidad\. Intentalo manana\.$/,
    (m) => `Ya se crearon ${m[1]} enlaces hoy en esta comunidad. Inténtalo mañana.`,
  ],
];

/** Devuelve la frase con tildes si es una de las nuestras; si no, la misma. */
export function acentuar(mensaje: string): string {
  const exacto = ACENTUADO[mensaje];
  if (exacto) return exacto;
  for (const [re, forma] of ACENTUADO_CON_NUMERO) {
    const m = mensaje.match(re);
    if (m) return forma(m);
  }
  return mensaje;
}

/**
 * Devuelve SIEMPRE un string listo para un toast o un banner.
 *
 * - Codigo conocido + texto nuestro -> el texto nuestro (trae los numeros
 *   reales de la cuota).
 * - Codigo conocido + texto del motor -> el generico del codigo.
 * - Cualquier otra cosa -> MENSAJE_GENERICO. Nunca se enseña el mensaje del
 *   motor: nombra columnas y policies.
 */
export function traducirErrorComunidad(error: unknown): string {
  const e = normalizar(error);
  if (!e) return MENSAJE_GENERICO;

  const code = e.code ?? "";
  const message = (e.message ?? "").trim();

  if (code in GENERICO_POR_CODIGO) {
    if (esTextoNuestro(message)) return acentuar(message);
    return GENERICO_POR_CODIGO[code]!;
  }

  // Rate limit de la app (lib/rate-limit.ts) y errores que ya vienen
  // traducidos por una accion: llegan sin codigo y en espanol.
  if (!code && esTextoNuestro(message)) return acentuar(message);

  return MENSAJE_GENERICO;
}

/** true si el error es una cuota (23514): la UI puede pintar el tiempo que falta. */
export function esErrorDeCuota(error: unknown): boolean {
  return normalizar(error)?.code === CODIGO_CUOTA;
}

/** true si es un 42501: la UI puede ofrecer unirse o iniciar sesion. */
export function esErrorDePermiso(error: unknown): boolean {
  return normalizar(error)?.code === CODIGO_PERMISO;
}

/** true si es un P0002: la comunidad o la publicacion ya no esta. */
export function esErrorNoDisponible(error: unknown): boolean {
  return normalizar(error)?.code === CODIGO_NO_EXISTE;
}

/** true si la base no contesto. Los otros dos si son respuesta: que ya no esta, o que no se puede ver. */
export function esFalloDeLectura(error: unknown): boolean {
  return !!error && !esErrorNoDisponible(error) && !esErrorDePermiso(error);
}

/**
 * Tiempo que falta hasta `hasta` en palabras cortas ("en 3 h", "en 25 min").
 * Para el boton de fundar deshabilitado (decision 10) y para las cuotas con
 * `siguiente_en`. Devuelve null si la fecha ya paso o no se puede leer.
 */
export function tiempoQueFalta(hasta: string | null | undefined, ahora: number = Date.now()): string | null {
  if (!hasta) return null;
  const objetivo = Date.parse(hasta);
  if (Number.isNaN(objetivo)) return null;
  const ms = objetivo - ahora;
  if (ms <= 0) return null;
  const minutos = Math.ceil(ms / 60_000);
  if (minutos < 60) return `${minutos} min`;
  const horas = Math.floor(minutos / 60);
  const resto = minutos % 60;
  if (horas < 24) return resto > 0 ? `${horas} h ${resto} min` : `${horas} h`;
  const dias = Math.floor(horas / 24);
  return `${dias} d ${horas % 24} h`;
}

/**
 * true si fundar_comunidad_v2 rechazo repetir un creation_id con datos
 * distintos: la comunidad de ese id ya se guardo en un envio anterior.
 */
export function creacionYaGuardada(mensaje: string): boolean {
  return /creaci[oó]n ya no se puede repetir/i.test(mensaje);
}

/**
 * true si la base no encontro a la persona en la comunidad, al sacarla o al
 * nombrarla o quitarla de moderador: ya habia salido, por un envio anterior o
 * por su cuenta. No queda nada que hacer con ella.
 */
export function yaNoEsMiembro(mensaje: string): boolean {
  return /no es miembro de la comunidad/i.test(mensaje);
}
