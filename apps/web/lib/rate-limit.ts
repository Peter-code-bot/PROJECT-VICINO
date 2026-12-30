import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { frenoEnMemoria } from "./freno-en-memoria";
import { sinOrdenesDeUpstash } from "./observability/saneo-upstash";

/**
 * Extract the client IP from request/headers. Prefers x-forwarded-for
 * (first entry), falls back to x-real-ip, then "unknown".
 * Shared across middleware and server actions so the limit identifier
 * stays consistent — without this, an action that only checks
 * x-forwarded-for collapses every request lacking that header into a
 * single global quota.
 */
export function getClientIp(h: Headers): string {
  const forwarded = h.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const real = h.get("x-real-ip");
  if (real) return real;
  return "unknown";
}

// Boot strategy: if Upstash creds are absent (local dev without the .env
// vars, preview deploys before secrets are wired), build instances as null
// and treat enforce()/check() as no-ops. Production with creds gets real
// throttling. Never fail-closed on a missing dependency — that breaks devs.
const hasUpstash = Boolean(
  process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN,
);

/** Lo mas que una peticion espera a Redis, y un solo reintento: con los cinco del SDK se iban mas de cuatro segundos. */
const ESPERA_MS = 2_000;
const redis = hasUpstash ? Redis.fromEnv({ retry: { retries: 1, backoff: () => 100 } }) : null;

// Que la ausencia se oiga.
//
// Sin las credenciales todos los limitadores de este archivo valen null. Con
// eso enforce() y check() dejan pasar, para no romperle el entorno a nadie por
// una dependencia ausente (menos la clave del panel, que en produccion cierra);
// enforceStrict() y checkStrict(), los de crear la cuenta y darse de baja,
// cierran siempre.
//
// En desarrollo es lo esperado. En produccion seria quedarse sin freno en el
// login, las escrituras y la busqueda sin que nadie lo dijera: paso hasta el
// 4-oct-2026, cuando entraron las credenciales. Ese dia /auth/callback-server,
// que admite 20/min por IP, ya rechazo la peticion 21.
//
// Hoy la senal que cuenta es el guard de build (scripts/check-rate-limit-env.mjs):
// desde 6eb060c ROMPE el despliegue de produccion si faltan las credenciales, y
// el build es lo unico que ocurre exactamente una vez por despliegue. Con ese
// guard este aviso en caliente ya no puede salir en produccion; se queda en los
// logs de Vercel como red por si alguien lo quita.
let yaAvisado = false;

function avisarSiNoHayFreno(): void {
  if (hasUpstash || yaAvisado) return;
  // VERCEL_ENV y no NODE_ENV: NODE_ENV tambien vale "production" en cada build
  // de preview, asi que el preview alimentaba el mismo issue.
  if (process.env.VERCEL_ENV !== "production") return;
  yaAvisado = true;
  const mensaje =
    "[rate-limit] NO HAY LIMITE DE PETICIONES EN PRODUCCION: faltan " +
    "UPSTASH_REDIS_REST_URL y/o UPSTASH_REDIS_REST_TOKEN. Todos los limitadores " +
    "de lib/rate-limit.ts estan inactivos: login, escrituras, busqueda y reportes " +
    "aceptan peticiones sin freno.";
  // Solo a los logs, ya NO a Sentry (6-oct-2026). `yaAvisado` es una variable
  // de modulo, o sea POR ISOLATE: en Vercel eso no es una vez por despliegue
  // sino una vez por arranque en frio, en los dos runtimes (Node y Edge) y en
  // cada region. Asi salieron 77 eventos en una semana, el 62 % del volumen,
  // para decir 77 veces lo mismo.
  //
  // 074dde5 lo habia bajado a "warning" creyendo que asi salia del recuento de
  // errores. No sale: el nivel lo saca de la lista de issues de nivel error y de
  // la regla de alerta, pero el total de errores del reporte semanal suma los
  // eventos aceptados de TODOS los niveles, y la cuota mensual tambien. Es el
  // sospechoso principal de los 756 «errores» del reporte del 25-sep al 2-oct,
  // en el que los issues de nivel error suman unos 41 (hipotesis: se cierra en
  // Discover, dataset errors, filtrando !level:error y agrupando por titulo).
  console.error(mensaje);
}

/** Con que cuenta cada freno mientras Redis no contesta: su mismo tope y su misma ventana, por instancia. */
const respaldos = new WeakMap<Ratelimit, (identifier: string) => boolean>();
const MS = { s: 1_000, m: 60_000, h: 3_600_000 } as const;
type Ventana = `${number} ${keyof typeof MS}`;

// `analytics` va apagado para todos. El freno no lo necesita: encendido,
// @upstash/ratelimit escribe ademas, por cada limit(), el identificador de la
// cubeta (IP o id de usuario) con hora y resultado en claves
// `<prefix>:events:<hora>` SIN caducidad (la retencion que pide el SDK la
// ignora @upstash/core-analytics 0.0.10). Las claves del contador si caducan.
// Lo vigila lib/rate-limit.test.ts en cada freno de este archivo.
function makeLimiter(
  window: Ventana,
  count: number,
  prefix: string,
  analytics = false,
  desdeLaPrimera = false,
) {
  if (!redis) return null;
  const limit = new Ratelimit({
    redis,
    limiter: desdeLaPrimera ? Ratelimit.tokenBucket(count, window, count) : Ratelimit.slidingWindow(count, window),
    prefix,
    analytics,
    timeout: ESPERA_MS,
  });
  const [cuantos, unidad] = window.split(" ") as [string, keyof typeof MS];
  const memoria = frenoEnMemoria({ tope: count, ventanaMs: Number(cuantos) * MS[unidad] });
  respaldos.set(limit, (identifier) => memoria.permitir(`${prefix}:${identifier}`));
  return limit;
}

// Entrar, registrarse y la contraseña que pide la baja. Cinco en quince minutos:
// quien se sabe su contraseña rara vez la falla mas veces. Nunca por IP sola,
// porque por una IP salen a internet una escuela o un tianguis enteros. Entrar
// cuenta por red MAS correo: por correo solo, cualquiera podria bloquear la
// entrada de otra persona. Registrarse, por correo; la baja, por cuenta.
export const authRateLimit = makeLimiter("15 m", 5, "rl:auth");

// Las mismas puertas, por red: holgados, porque detras hay gente distinta.
//
// Entrar: 40 es un salon entero entrando a la vez, y sigue frenando a quien
// prueba una contraseña contra muchos correos.
export const entrarIpRateLimit = makeLimiter("15 m", 40, "rl:entrar-ip");
// Registrarse: 30 es un grupo entero haciendo su cuenta a la vez. Menos que
// entrar porque cada alta manda un correo. Si la respuesta es que ese correo ya
// tiene cuenta, el intento gasta GASTO_DE_EXISTENTE mas: caben cinco.
export const registroIpRateLimit = makeLimiter("15 m", 30, "rl:registro-ip");
export const GASTO_DE_EXISTENTE = 5;
// Recuperar la contraseña: 20, contando pedir el enlace y poner la nueva. La
// olvida menos gente de la que entra.
export const recuperarIpRateLimit = makeLimiter("15 m", 20, "rl:recuperar-ip");
// Y por correo, que protege el buzon de un tercero: cualquiera puede escribir el
// correo de otra persona. Cinco por hora, como el reenvio de codigos.
export const recuperarRateLimit = makeLimiter("1 h", 5, "rl:recuperar");

// OAuth callback — Supabase occasionally retries the callback in OAuth flows,
// so this gets its own, more permissive tier to avoid breaking legitimate
// retries. Per IP.
export const oauthCallbackRateLimit = makeLimiter("1 m", 20, "rl:oauth-cb");

// Authenticated write actions (createProduct, sendMessage, toggleFavorite,
// admin actions, etc.). Per user. 30/min is well above human pace but blocks
// scripted abuse.
export const writeRateLimit = makeLimiter("1 m", 30, "rl:write");

// Los cambios de perfil y las consultas de ID no guardan eventos de analítica.
export const profileEditWriteRateLimit = makeLimiter("1 m", 30, "rl:profile-edit", false);
export const profileUsernameLookupRateLimit = makeLimiter("1 m", 60, "rl:profile-username", false);

// Read receipts are background acknowledgements, not sends. Sharing the write
// quota would let incoming messages exhaust the user's ability to reply.
export const chatReadRateLimit = makeLimiter("1 m", 60, "rl:chat-read");

// Heavy reads (search, nearby_products). Per IP. 60/min is above any
// reasonable UI cadence; below scraping speeds.
export const readHeavyRateLimit = makeLimiter("1 m", 60, "rl:read");

// Pagina de un enlace de invitacion (/comunidades/unirse/<token>), desde
// proxy.ts. Por IP, como readHeavyRateLimit, pero mas holgado a proposito: el
// enlace se reparte en eventos, a menudo como QR, y la sala entera lo abre a la
// vez detras de la misma Wi-Fi. Unas 100 personas en un minuto, a 2 o 3 cargas
// cada una (la pagina, "Unirme" y algun refresco), ya pasan de 60. Con 300 caben,
// y una sola IP sigue sin pasar de 5 cargas por segundo, de media. `analytics`
// en false: no queda registro de que IP abrio un enlace de invitacion. Solo se
// guarda el contador de la ventana, con la IP en su clave, y caduca a los dos
// minutos.
export const unirseRateLimit = makeLimiter("1 m", 300, "rl:unirse", false);

// Navegar: abrir una pagina (`pagina:`, en proxy.ts), los datos de la sesion que
// pide al abrirse (`sesion:`) y bajar por el feed (`feed:`), cada cosa en su
// cubeta. Por IP, y 300 por lo mismo que la invitacion: a unas diez por minuto y
// persona, en 60 caben seis navegando a la vez y en 300, treinta.
export const paginaRateLimit = makeLimiter("1 m", 300, "rl:pagina");

// Contraseña de seguridad del panel de admin (cambios de rol). Por cuenta
// admin. Sin un freno propio, el modal de confirmacion seria un oraculo:
// quien ya tiene sesion de admin podria probar contraseñas hasta acertar y
// repartirse el rol a si mismo o a otra cuenta. Diez intentos en quince
// minutos deja margen a un dedo torpe y cierra la fuerza bruta.
export const adminSecurityRateLimit = makeLimiter("15 m", 10, "rl:admin-seguridad");

// Minimapa de la ficha (/api/products/[id]/location-map). Cada peticion que
// pasa el filtro es una consulta con service_role mas un snapshot firmado de
// Apple Maps, que se cobra por llamada. Tiene cubo propio a proposito y
// documentado aqui, como el token de MapKit: 20/min por IP cubre a alguien
// abriendo fichas a mano (una imagen por ficha y por tema, y el navegador la
// guarda un dia), y corta un rastreador que recorra el catalogo por ids.
export const productMapRateLimit = makeLimiter("1 m", 20, "rl:product-map");

// Clics a los enlaces externos de un negocio (Instagram, WhatsApp, Maps,
// resenas). Lo llama cualquiera que vea una ficha, con o sin sesion. El
// identificador lo arma lib/perfil/cubeta-clic.ts: el id de usuario si hay
// sesion, y si no un resumen (hash con la fecha) de la IP, nunca la IP en
// claro. `analytics` en false: estos clics prometen no guardar nada de quien
// toca, y la analitica del SDK persistiria el identificador sin caducidad.
// 20 por minuto es mas de lo que una persona toca en una ficha. El RPC pone
// ademas un freno por negocio, porque es ejecutable con la llave anon sin
// pasar por aqui.
export const clicEnlaceRateLimit = makeLimiter("1 m", 20, "rl:clic-enlace", false);

// Visitas a una publicacion (/api/publicaciones/visita). Las tres cubetas son resumenes con el dia de Puebla
// (lib/cubeta-ip.ts): ni la red, ni el navegador, ni la cuenta quedan a la vista.
//
// Por red, 300 por minuto por lo mismo que navegar. Por persona y publicacion, una al dia: la cubeta cuenta desde
// la primera visita, porque una ventana de 24 horas empieza a las seis de la tarde de Puebla y partiria el dia en
// dos. Por red y publicacion, sesenta por hora: las personas distintas de una misma Wi-Fi.
export const visitaRedRateLimit = makeLimiter("1 m", 300, "rl:visita-red", false);
export const visitaDelDiaRateLimit = makeLimiter("24 h", 1, "rl:visita-dia", false, true);
export const visitaPublicacionRateLimit = makeLimiter("1 h", 60, "rl:visita-publicacion", false);

// Bandeja de WhatsApp (fase 2 de INT-CRM-20261104).
//
// Webhook: lo llama Meta, sin sesion. La cubeta es un resumen con fecha de la
// IP (lib/cubeta-ip.ts), nunca la IP, y sin analitica. Generoso a proposito:
// Meta agrupa avisos y reintenta hasta 7 dias lo que no ve con 200, y frenar
// a Meta solo retrasa mensajes reales. Lo que de verdad protege la base es la
// firma, que se verifica en el RPC.
export const webhookWhatsAppRateLimit = makeLimiter("1 m", 600, "rl:wa-webhook", false);
// Respuestas desde la bandeja: por usuario. El RPC frena ademas por negocio
// (30 por minuto), porque es ejecutable con la llave anon sin pasar por aqui.
export const whatsappEnvioRateLimit = makeLimiter("1 m", 30, "rl:wa-envio", false);

// Lo mismo para la bandeja de Instagram y Messenger, con cubetas propias: un pico
// en una red no debe frenar los mensajes de otra.
export const webhookMetaRateLimit = makeLimiter("1 m", 600, "rl:meta-webhook", false);
export const metaEnvioRateLimit = makeLimiter("1 m", 30, "rl:meta-envio", false);

// Los pasos de «Mis redes» en conectar.vicinomarket.com, que no tiene sesion: por
// IP, en resumen y con fecha (lib/cubeta-ip.ts). Conectar una cuenta gasta dos o
// tres; sesenta deja conectar a la vez a un mercado entero con la misma red. Un pase
// no depende de esto: son 256 bits al azar.
export const viajeDeRedRateLimit = makeLimiter("1 m", 60, "rl:viaje-redes", false);

// Reportes de contenido, menos los de seguridad infantil.
//
// Por cuenta: tres reportes ocultan algo, y cada uno le da trabajo al equipo.
// La base repite este tope para quien no pasa por /api/reports.
//
// Por IP: la cuota por cuenta no sirve de nada contra quien se registra veinte
// veces. Mas holgada porque una IP puede ser un cafe entero.
export const reportRateLimit = makeLimiter("1 h", 10, "rl:report");
export const reportIpRateLimit = makeLimiter("1 h", 30, "rl:report-ip");
// Los de seguridad infantil no gastan esas dos: perder uno es peor que recibir
// de mas. Treinta por minuto corta un bucle y no a una persona. Sin analitica:
// guardaria quien los manda. El correo que les sigue la usa aparte, por lo
// reportado (app/api/admin/report-webhook/route.ts).
export const reportUrgenteRateLimit = makeLimiter("1 m", 30, "rl:report-urgente", false);

// Verificacion de documento. Cada invocacion es una llamada de vision de
// OpenAI, o sea que cada peticion cuesta dinero real de la cuenta del
// proyecto. Sin freno, un bucle autenticado vacia el saldo.
//
// Cinco a la hora es holgado para el caso legitimo: una persona verifica su
// identidad una vez, y si sale mal reintenta un par de veces con otra foto.
export const verificacionRateLimit = makeLimiter("1 h", 5, "rl:verificacion");

// Codigo de verificacion por correo. Cuatro limitadores porque son abusos
// distintos y una sola cuota no los cubre.
//
// Por correo al COMPROBAR: es la defensa contra adivinar el codigo. Va por
// correo y no por IP a proposito: el ataque de fuerza bruta se dirige a UNA
// cuenta, y una cuota por IP castigaria a la cafeteria entera mientras el
// atacante rota de IP y sigue. Diez en quince minutos deja margen para dedos
// gordos y sigue dejando el espacio de seis digitos fuera de alcance.
//
// Por IP al COMPROBAR: la cuota por correo no frena a quien prueba un codigo
// contra mil correos distintos. Mas holgada porque una IP puede ser un barrio:
// noventa son las 30 altas que caben por red, a tres intentos cada una.
//
// Por correo al REENVIAR: esto no protege a VICINO, protege la bandeja de
// entrada de un tercero. Sin freno, cualquiera escribe el correo de otra
// persona y le llena el buzon. Supabase ya impone 60 s entre envios al mismo
// correo (smtp_max_frequency); esto pone el techo de la hora.
//
// Por IP al REENVIAR: lo mismo contra muchos buzones. Cuarenta por hora, para que
// de las 120 altas que caben por red en ese rato una de cada tres pueda pedir
// otro codigo.
export const otpVerifyRateLimit = makeLimiter("15 m", 10, "rl:otp-verify");
export const otpVerifyIpRateLimit = makeLimiter("15 m", 90, "rl:otp-verify-ip");
export const otpResendRateLimit = makeLimiter("1 h", 5, "rl:otp-resend");
export const otpResendIpRateLimit = makeLimiter("1 h", 40, "rl:otp-resend-ip");

// Emision de tokens de MapKit (/api/mapkit/token). Cada peticion firma un
// ES256 y devuelve una credencial de 30 minutos contra la cuenta de Apple
// Developer del proyecto: sin freno, un bucle gasta cuota de Apple que se
// paga y que no es nuestra de reponer.
//
// LOS NUMEROS SALEN DE LA CADENCIA MEDIDA, no de la intuicion. Un cliente
// legitimo gasta UNA peticion por CARGA DE DOCUMENTO que llegue a montar un
// mapa -- no una por pagina ni una por montaje: use-mapkit.ts sale antes de
// pedir si `window.mapkit` ya existe, memoiza la promesa de arranque para que
// varios mapas del mismo commit de React compartan una sola peticion, y reusa
// el primer token en el primer authorizationCallback. Sumar despues: una por
// cada refresco que pida Apple pasados los 30 minutos, y una por cada clic de
// "Reintentar cargar mapa". El peor caso honesto es alguien en /vender
// recargando mientras ajusta su direccion: del orden de 10-15 en cinco
// minutos.
//
// 60 cada 5 minutos, y no algo apretado tipo 5/min, PORQUE LA IP NO ES UNA
// PERSONA. Telcel e Izzi meten barrios enteros detras del mismo NAT: una
// cuota estrecha aqui no frena a un recolector, apaga el mapa a todo un
// vecindario. 60 deja sitio a varios dispositivos exigentes a la vez y aun
// asi corta a cualquiera que pase de 12/min sostenidos.
export const mapkitTokenRateLimit = makeLimiter("5 m", 60, "rl:mapkit");

// Mismo endpoint, cubo aparte y mas estrecho, para las peticiones que no
// traen NI Origin NI Referer.
//
// Ese caso existe de forma legitima -- un GET de mismo origen no lleva Origin,
// y el Referer lo puede recortar un navegador con privacidad estricta, una
// extension o un WebView de terceros -- asi que no se rechaza. Pero tampoco
// hay ningun navegador normal que caiga ahi de forma SOSTENIDA, y es la unica
// forma de pedir tokens desde fuera del sitio.
//
// Dicho claro porque se presta a confusion: Origin y Referer NO AUTENTICAN a
// nadie. Cualquiera las falsifica con una linea de curl. No son una puerta,
// son una etiqueta para elegir cubo: quien las falsifique cae en el cubo
// holgado, y ahi lo frena la cuota, no la lista de origenes.
export const mapkitTokenAnonRateLimit = makeLimiter("5 m", 15, "rl:mapkit-anon");

// Emision de pases de Wallet (descarga del .pkpass y enlace de Google). Cada
// peticion firma un archivo o hace hasta cuatro llamadas a la API de Google
// con la cuota del proyecto, asi que no comparte el cubo de escrituras: cinco
// por minuto y por cuenta cubren a alguien añadiendo su tarjeta en dos
// telefonos y cortan un bucle.
export const walletEmitRateLimit = makeLimiter("1 m", 5, "rl:wallet-emitir");

// Web service de Apple (/api/wallet/apple/v1/*). Lo llaman los telefonos, no
// personas, y tres de sus rutas no llevan sesion: por IP, holgado para un NAT
// de barrio y suficiente para cortar la enumeracion de tokens o el spam al
// registro de dispositivos.
export const walletWebServiceRateLimit = makeLimiter("1 m", 60, "rl:wallet-apple");

/**
 * `segundos`: cuanto falta para volver a intentarlo, si el contador lo dijo.
 * `sinFreno`: enforceStrict cerro porque el contador no contesta, no por el tope.
 */
type EnforceResult = { ok: true } | { ok: false; error: string; segundos?: number; sinFreno?: true };

/** Al tope. `reset` es cuando acaba la ventana, en milisegundos: a mas tardar entonces vuelve a caber uno. Si no viene, solo el texto. */
function alTope(reset: number | undefined): EnforceResult {
  const error = "Demasiadas solicitudes. Espera un momento e intenta de nuevo.";
  const segundos = Math.ceil(((reset ?? 0) - Date.now()) / 1000);
  return segundos > 0 ? { ok: false, error, segundos } : { ok: false, error };
}

/**
 * Por que fallo el freno, sin de quien era: el SDK pega a su error las ordenes
 * que mando, y lo que se escribe en la consola llega a Sentry junto al
 * siguiente error. Sin conexion el error solo dice «fetch failed»: el codigo
 * de la causa va detras.
 */
function motivoDe(err: unknown): string {
  const causa = err instanceof Error ? (err.cause as { code?: unknown } | undefined)?.code : undefined;
  return `${sinOrdenesDeUpstash(String(err))}${causa ? ` (${String(causa)})` : ""}`;
}

// Mientras Redis no contesta. Tras un fallo se cuenta en memoria sin preguntarle, y cada
// PAUSA_MS le pregunta una sola peticion, para saber si ya volvio.
const PAUSA_MS = 30_000;
const ENTRE_AVISOS_MS = 60 * 60_000;
let fallosSeguidos = 0;
let sinPreguntarHasta = 0;
let ultimoAviso = Number.NEGATIVE_INFINITY;

/** `antes`: cuantos fallos iban cuando se pregunto. Las que fallan a la vez son el mismo. */
function anotarFallo(motivo: string, antes: number): void {
  if (fallosSeguidos !== antes) return;
  fallosSeguidos += 1;
  sinPreguntarHasta = Date.now() + PAUSA_MS;
  console.warn("[rate-limit] Redis no contesta, se cuenta en memoria:", motivo);
  // Al segundo seguido: uno suelto se arregla solo. Una vez por caida y por instancia, y no
  // mas de una por hora; Sentry junta las de todas en un solo problema.
  if (fallosSeguidos !== 2 || Date.now() - ultimoAviso < ENTRE_AVISOS_MS) return;
  ultimoAviso = Date.now();
  void import("@sentry/nextjs")
    .then((Sentry) =>
      Sentry.captureMessage("[rate-limit] Redis no contesta: los topes se cuentan en memoria, por instancia", {
        level: "error",
        fingerprint: ["freno-en-memoria"],
        tags: { pieza: "freno" },
        extra: { motivo },
      }),
    )
    .catch((err) => console.error("[rate-limit] no se pudo avisar:", String(err)));
}

/** Lo que dice Redis o, si no contesta, la cuenta en memoria. */
async function contar(limit: Ratelimit, identifier: string): Promise<{ success: boolean; reset?: number }> {
  const enMemoria = respaldos.get(limit);
  const sinRedis = () => ({ success: enMemoria ? enMemoria(identifier) : true });
  if (enMemoria && Date.now() < sinPreguntarHasta) return sinRedis();
  const antes = fallosSeguidos;
  // Las que lleguen mientras esta pregunta no esperan con ella.
  if (antes > 0) sinPreguntarHasta = Date.now() + PAUSA_MS;
  try {
    const respuesta = await limit.limit(identifier);
    // Ya estaba al tope: lo recuerda el SDK sin preguntarle a Redis, asi que no dice si volvio.
    // La pregunta le toca a la siguiente.
    if (respuesta.reason === "cacheBlock") {
      if (antes > 0) sinPreguntarHasta = 0;
      return respuesta;
    }
    if (respuesta.reason !== "timeout") {
      fallosSeguidos = 0;
      sinPreguntarHasta = 0;
      return respuesta;
    }
    anotarFallo(`sin respuesta en ${ESPERA_MS} ms`, antes);
  } catch (err) {
    anotarFallo(motivoDe(err), antes);
  }
  return sinRedis();
}

/**
 * Call as the first post-auth line of a sensitive server action.
 *   const { data: { user } } = await supabase.auth.getUser();
 *   if (!user) return { error: "..." };
 *   const rate = await enforce(writeRateLimit, `write:${user.id}`);
 *   if (!rate.ok) return { error: rate.error };
 *
 * If Upstash is down it counts in memory instead (contar): nobody is locked
 * out and the limit still holds. Genuine throttling returns ok: false.
 */
export async function enforce(
  limit: Ratelimit | null,
  identifier: string,
): Promise<EnforceResult> {
  const estrictoAdmin =
    identifier.startsWith("admin-seguridad:") && process.env.VERCEL_ENV === "production";

  if (!limit) {
    avisarSiNoHayFreno();
    if (estrictoAdmin) {
      return {
        ok: false,
        error: "El límite de seguridad del panel no está disponible en producción. Intenta de nuevo más tarde.",
      };
    }
    return { ok: true };
  }
  if (estrictoAdmin) {
    const cerrado = {
      ok: false,
      error: "No pudimos validar el límite de seguridad del panel. Intenta de nuevo más tarde.",
    } as const;
    try {
      const { success, reason, reset } = await limit.limit(identifier);
      if (reason === "timeout") return cerrado;
      return success ? { ok: true } : alTope(reset);
    } catch (err) {
      console.error("[rate-limit] fail-closed admin-seguridad:", motivoDe(err));
      return cerrado;
    }
  }
  const { success, reset } = await contar(limit, identifier);
  return success ? { ok: true } : alTope(reset);
}

/** Duplicate-email lookup must never run without a working throttle. */
export async function enforceStrict(limit: Ratelimit | null, identifier: string, gasto = 1): Promise<EnforceResult> {
  const cerrado = { ok: false, error: "No pudimos comprobar el correo. Intenta de nuevo más tarde.", sinFreno: true } as const;
  if (!limit) return cerrado;
  try {
    const { success, reason, reset } = await limit.limit(identifier, { rate: gasto });
    if (reason === "timeout") return cerrado;
    return success ? { ok: true } : alTope(reset);
  } catch {
    return cerrado;
  }
}

/**
 * Middleware-friendly variant: returns success/fail without throwing.
 * Use from middleware.ts to short-circuit the request with 429.
 */
export async function check(
  limit: Ratelimit | null,
  identifier: string,
): Promise<{ success: boolean }> {
  if (!limit) {
    avisarSiNoHayFreno();
    return { success: true };
  }
  return contar(limit, identifier);
}

/**
 * check() para lo que no se hace sin tope, como probar una contraseña: si el
 * freno falta, falla o no contesta a tiempo, lo dice en vez de dejar pasar.
 */
export async function checkStrict(
  limit: Ratelimit | null,
  identifier: string,
): Promise<"pasa" | "tope" | "sin_freno"> {
  if (!limit) {
    avisarSiNoHayFreno();
    return "sin_freno";
  }
  try {
    const { success, reason } = await limit.limit(identifier);
    if (reason === "timeout") return "sin_freno";
    return success ? "pasa" : "tope";
  } catch (err) {
    console.error("[rate-limit] fail-closed after error:", motivoDe(err));
    return "sin_freno";
  }
}
