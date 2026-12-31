/**
 * URLs para Sentry sin coordenadas, sin la busqueda del panel de admin y sin
 * la query de las APIs que la usan para filtros o firmas. No tocan la red, y
 * devuelven el MISMO texto si no habia nada que quitar. Del entorno solo leen el
 * interruptor de la bandeja unificada (sinUuids).
 *
 * Que se quita y por que:
 *
 * - Los parametros de ubicacion (lat, lng, radio, center, vicino_location,
 *   bounds...; ver esClaveDeUbicacion) de la query y del fragmento de
 *   cualquier URL. El fragmento importa: la cache de sesion pide
 *   `/api/session/home?#vicino_location=<lat>,<lng>;vicino_radius=<m>`.
 * - La query y el fragmento ENTEROS de toda ruta /admin o /admin/... (y de
 *   sus APIs, /api/admin/...): el buscador del panel
 *   (/admin/users?q=<nombre, correo o codigo>) es lo que un administrador
 *   escribe sobre otra persona, y cualquier otro parametro del panel apunta a
 *   una cuenta concreta. Se reconoce codificada (/%61dmin),
 *   en mayusculas, con barras invertidas, con // o con segmentos de punto, y
 *   con el metodo delante ("GET /admin/users?q=...", el nombre de una
 *   transaccion o la descripcion de un span).
 * - La query y el fragmento enteros de las APIs de Supabase (PostgREST,
 *   Storage, Functions, Auth, Realtime), por host (*.supabase.co) y por ruta
 *   (/rest/v1/...): ahi viajan los filtros con coordenadas
 *   (?ubicacion_lat=gte.19.0), los argumentos de una RPC por GET, el token de
 *   una URL firmada de Storage y la apikey del websocket. Y las de
 *   *.apple-mapkit.com (el snapshot lleva center y la firma).
 * - Lo mismo DENTRO del valor de un parametro que sea otra URL: el middleware
 *   manda a /login?next=<ruta con su query codificada>, asi que una sesion de
 *   admin que caduca en /admin/users?q=... deja la busqueda en el next.
 * - El parametro username de cualquier query: el onboarding prueba el @usuario
 *   que escribe la persona en /api/onboarding/usuario?username=...
 * - El parametro eliminar: el id de la cuenta que se va a borrar, cuando la
 *   persona vuelve de identificarse (rutaParaTerminarBaja).
 * - Los parametros payment_intent y payment_intent_client_secret: Stripe los
 *   pone en /pagar/<orden> cuando el banco saco a la persona de la pagina, y
 *   con el secreto se puede leer y confirmar ese pago.
 * - Las llaves y los pases de un solo uso (PARAMETROS_CON_LLAVE): el codigo y
 *   los tokens con que se entra a VICINO, y lo que se cruza con Meta.
 * - En la RUTA, aunque no haya query: el identificador del dispositivo de
 *   Apple Wallet (/api/wallet/apple/v1/devices/<dispositivo>/...), que lo
 *   identifica de forma estable, y el codigo de una solicitud de borrado
 *   (/borrado-de-datos/<codigo>), con el que se ve como va. Salen como
 *   [redactado]. Con la bandeja unificada encendida, tambien los ids de un chat
 *   y de sus fotos (RUTA_DE_CHAT).
 * - Los parametros que la CDN de Vercel anade a la query de una ruta dinamica
 *   (nxtP<segmento>, nxtI<segmento>): repiten la ruta, dispositivo incluido.
 *
 * Un ? o un # codificados (%3F, %23, %253F) cuentan como los de verdad: lo que
 * va detras se revisa con las mismas reglas.
 */

import { REDACTADO, esClaveDeUbicacion, sinUuids } from "./saneo-coordenadas";

/**
 * Hosts que llevan coordenadas, firmas o filtros en la query: se mandan sin
 * query ni fragmento. MapKit JS pide mosaicos y datos a *.apple-mapkit.com y a
 * *.apple.com (por eso estan en img-src y connect-src de la CSP), con las
 * coordenadas del mosaico (x, y, z) de la zona que se mira.
 */
const HOST_SIN_QUERY = /(?:^|\.)(?:apple-mapkit\.com|apple\.com|supabase\.co|supabase\.in)$/;
/** Las APIs de Supabase por su ruta, valga el host que valga (local, dominio propio). */
const RUTA_DE_SUPABASE = /^\/(?:rest|storage|functions|auth|realtime|graphql)\/v1(?:\/|$)/;
/** El panel y sus rutas de API, sobre la ruta ya normalizada. */
const RUTA_DE_ADMIN = /^\/(?:api\/)?admin(?:\/|$)/;
/**
 * "GET /ruta": nombre de transaccion o descripcion de span. Y "fetch GET <url>",
 * el nombre que Next 16 da al span de cada fetch del servidor
 * (server/lib/patch-fetch.js), con la URL completa: asi viajan las consultas a
 * PostgREST de los Server Components.
 */
const METODO_HTTP = /^((?:fetch\s+)?(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE)\s+)([\s\S]*)$/;
const ESQUEMA_Y_AUTORIDAD = /^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i;
/** Lo que parece una URL o una ruta: el valor de un parametro como next=, o un atributo href. */
const PARECE_URL = /^(?:(?:fetch\s+)?(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\s+)?(?:[a-z][a-z\d+.-]*:\/\/|\/)/i;
/** El grupo de captura hace que split() conserve los separadores originales. */
const SEPARADORES_DE_QUERY = /([&;])/;
/**
 * URLs anidadas en parametros que se desanidan. Pasado este nivel, la URL se
 * manda sin query: mas vale perder un parametro que dejar uno sin revisar.
 */
const PROFUNDIDAD_MAXIMA = 4;

/**
 * Parametros que identifican a una persona: el @usuario que se prueba en el
 * onboarding y la cuenta que se va a borrar. Solo la clave exacta, en
 * mayusculas o minusculas.
 */
const PARAMETROS_DE_PERSONA: ReadonlySet<string> = new Set(["username", "eliminar"]);

/** El pago y su secreto, que Stripe anade a la direccion al volver del banco. */
const PARAMETROS_DE_PAGO: ReadonlySet<string> = new Set(["payment_intent", "payment_intent_client_secret"]);

/** Quien tenga uno de estos valores puede entrar como otra persona o actuar por ella. */
const PARAMETROS_CON_LLAVE: ReadonlySet<string> = new Set([
  // Entrar a VICINO: la vuelta de Google o Apple, y los enlaces de los correos.
  "code",
  "state",
  "access_token",
  "refresh_token",
  "id_token",
  "token_hash",
  "provider_token",
  "provider_refresh_token",
  // Lo que se cruza con Meta: el canje de un codigo, sus firmas y el alta de los avisos.
  "client_secret",
  "input_token",
  "fb_exchange_token",
  "appsecret_proof",
  "appsecret_time",
  "signed_request",
  "hub.verify_token",
  // Los pases de VICINO para conectar una red.
  "boleto",
  "conexion",
]);
/** Y todo parametro que se llame token o secreto, solo o con apellido: long_lived_token, pageToken. */
const CLAVE_DE_LLAVE = /(?:^|[^a-z])(?:token|secret)$/;

function esLlave(clave: string): boolean {
  return PARAMETROS_CON_LLAVE.has(clave.toLowerCase()) || CLAVE_DE_LLAVE.test(clave.replace(/([a-z\d])([A-Z])/g, "$1_$2").toLowerCase());
}

/**
 * El segmento del dispositivo en la ruta del servicio web de Apple Wallet, en
 * cualquier parte del texto (con host, con metodo delante), en mayusculas y con
 * barras invertidas o repetidas. Un iPhone pide la ruta tal cual la da
 * webServiceURL; una con separadores codificados (%2F) no la manda un
 * dispositivo real. Sin cuantificadores anidados: la busqueda es lineal.
 */
const DISPOSITIVO_DE_WALLET = /((?:^|[\\/])wallet[\\/]+apple[\\/]+v1[\\/]+devices[\\/]+)([^\\/?#]+)/gi;
/** El codigo que Meta le da a quien pide que se borre lo suyo. Mismas formas, y tambien lineal. */
const CODIGO_DE_BORRADO = /((?:^|[\\/])borrado-de-datos[\\/]+)([^\\/?#]+)/gi;
/**
 * El chat abierto, /chat/<conversacion>, y sus fotos en Storage (CHAT_BUCKET):
 * chat-media/<conversacion>/<cuenta que manda>/<foto>.
 */
const RUTA_DE_CHAT = /(?:^|[\\/])chat(?:-media)?[\\/][^?#\s]+/gi;
/** [deviceId] en la plantilla de la ruta (http.route) o el [redactado] de una pasada anterior. */
const MARCADOR_DE_RUTA = /^\[[^\]]*\]$/;

const ocultarSegmento = (coincidencia: string, prefijo: string, segmento: string): string =>
  MARCADOR_DE_RUTA.test(segmento) ? coincidencia : `${prefijo}${REDACTADO}`;

/**
 * Al enrutar una ruta dinamica, la CDN de Vercel le anade a la query sus
 * parametros: nxtP<segmento>, y nxtI<segmento> en una ruta interceptada. Next
 * los quita de req.url (normalizeCdnUrl en next/dist/server/server-utils.js),
 * pero el SDK ya leyo la URL antes. Mismo prefijo que reconoce Next.
 */
const PARAMETRO_DE_RUTA_DE_NEXT = /^nxt[PI]/;

/** El parametro sale entero de la query: es de ubicacion, identifica a una persona, es de un pago, es una llave o repite la ruta. */
export function esParametroFuera(clave: string): boolean {
  const limpia = clave.trim();
  return (
    esClaveDeUbicacion(clave) ||
    PARAMETROS_DE_PERSONA.has(limpia.toLowerCase()) ||
    PARAMETROS_DE_PAGO.has(limpia.toLowerCase()) ||
    esLlave(limpia) ||
    PARAMETRO_DE_RUTA_DE_NEXT.test(limpia)
  );
}

/**
 * La ruta (o lo que haya antes de ? y #) sin el identificador del dispositivo de
 * Apple Wallet, el codigo de una solicitud de borrado ni, con la bandeja
 * unificada, los ids de un chat.
 */
export function sanearRuta(ruta: string): string {
  return ruta
    .replace(DISPOSITIVO_DE_WALLET, ocultarSegmento)
    .replace(CODIGO_DE_BORRADO, ocultarSegmento)
    .replace(RUTA_DE_CHAT, sinUuids);
}

function decodificarSeguro(texto: string): string {
  try {
    return decodeURIComponent(texto);
  } catch {
    // Un `%` suelto no es motivo para dejar pasar lo demas: se decodifica lo que se pueda.
    return texto.replace(/%[\da-f]{2}/gi, (secuencia) => {
      try {
        return decodeURIComponent(secuencia);
      } catch {
        return secuencia;
      }
    });
  }
}

function claveDelPar(par: string): string {
  const igual = par.indexOf("=");
  return decodificarSeguro((igual === -1 ? par : par.slice(0, igual)).replace(/\+/g, " "));
}

function hostDe(url: string): string | undefined {
  const autoridad = /^(?:[a-z][a-z\d+.-]*:)?\/\/([^/?#]*)/i.exec(url.trim().replace(/\\/g, "/"))?.[1];
  if (autoridad === undefined) return undefined;
  return autoridad
    .replace(/^.*@/, "")
    .replace(/:\d*$/, "")
    .replace(/\.$/, "")
    .toLowerCase();
}

/** Host de Apple MapKit o de Supabase; acepta el `server.address` de un span (host o host:puerto). */
export function esHostSinQuery(host: string | undefined): boolean {
  if (host === undefined) return false;
  return HOST_SIN_QUERY.test(host.toLowerCase().replace(/:\d*$/, "").replace(/\.$/, ""));
}

/**
 * La ruta como la ve el router: decodificada (hasta dos veces), en minusculas,
 * con \ como /, sin // repetidas, sin segmentos . y .. y sin barra final.
 */
function normalizarRuta(ruta: string): string {
  let decodificada = ruta;
  for (let vuelta = 0; vuelta < 2; vuelta++) {
    const siguiente = decodificarSeguro(decodificada);
    if (siguiente === decodificada) break;
    decodificada = siguiente;
  }
  const segmentos: string[] = [];
  for (const segmento of decodificada.replace(/\\/g, "/").toLowerCase().split("/")) {
    if (segmento === "" || segmento === ".") continue;
    if (segmento === "..") segmentos.pop();
    else segmentos.push(segmento);
  }
  return `/${segmentos.join("/")}`;
}

/**
 * Las rutas que puede significar `base` (lo de antes de ? y #). Una URL que
 * empieza con // es ambigua: para el navegador es otro host, pero un nombre de
 * transaccion o una ruta mal formada dicen lo mismo con una barra de mas. Se
 * revisan las dos lecturas: quitar la query de mas no cuesta nada.
 */
function rutasDe(base: string): string[] {
  const sinMetodo = METODO_HTTP.exec(base)?.[2] ?? base;
  const conBarras = sinMetodo.trim().replace(/\\/g, "/");
  if (ESQUEMA_Y_AUTORIDAD.test(conBarras)) return [conBarras.replace(ESQUEMA_Y_AUTORIDAD, "")];
  if (conBarras.startsWith("//")) return [conBarras.replace(/^\/\/[^/?#]*/, ""), conBarras];
  return [conBarras];
}

/** /admin, /admin/... y las rutas de API del panel (/api/admin/...). */
function esRutaDeAdmin(ruta: string): boolean {
  return RUTA_DE_ADMIN.test(normalizarRuta(ruta));
}

/** Donde acaba la ruta: en ? o #, tal cual o codificados una o mas veces. */
const FIN_DE_RUTA = /[?#]|%(?:25)*(?:3f|23)/i;
const FIN_DE_RUTA_CODIFICADO = /%((?:25)*)(?:3f|23)/i;

/** La ruta sola: sin query ni fragmento, vengan escritos como vengan. */
export function antesDeQuery(url: string): string {
  return url.split(FIN_DE_RUTA, 1)[0] ?? "";
}

/** Ruta /admin o /admin/..., con o sin host, metodo, query o variantes codificadas. */
export function esUrlDeAdmin(url: string): boolean {
  return rutasDe(antesDeQuery(url)).some(esRutaDeAdmin);
}

/** La URL va sin query ni fragmento: panel de admin, APIs de Supabase o Apple MapKit. */
export function exigeSinQuery(url: string): boolean {
  const base = antesDeQuery(url);
  if (base.trim() === "") return false;
  if (esHostSinQuery(hostDe(METODO_HTTP.exec(base)?.[2] ?? base))) return true;
  return rutasDe(base).some((ruta) => esRutaDeAdmin(ruta) || RUTA_DE_SUPABASE.test(normalizarRuta(ruta)));
}

/** Ruta o URL, con o sin metodo delante: candidata a llevar otra URL anidada. */
export function pareceUrl(texto: string): boolean {
  return PARECE_URL.test(texto);
}

/**
 * El valor de un parametro si es otra URL (codificada una o dos veces, %2F o
 * %252F), o si lleva su propia query aunque no empiece con una barra.
 */
function urlDelValor(valor: string): string | undefined {
  const una = decodificarSeguro(valor);
  if (pareceUrl(una)) return una;
  const dos = decodificarSeguro(una);
  if (dos !== una && pareceUrl(dos)) return dos;
  return FIN_DE_RUTA.test(una) ? una : undefined;
}

function sanearValorDelPar(valor: string, profundidad: number): string {
  const decodificado = urlDelValor(valor);
  if (decodificado === undefined) return valor;
  const limpio = sanearConMetodo(decodificado, false, profundidad + 1);
  return limpio === decodificado ? valor : encodeURIComponent(limpio);
}

/** Un par clave=valor: undefined si sale entero (esParametroFuera); si su valor es otra URL, saneada. */
function sanearPar(par: string, profundidad: number): string | undefined {
  if (esParametroFuera(claveDelPar(par))) return undefined;
  const igual = par.indexOf("=");
  if (igual === -1) return par;
  const valor = par.slice(igual + 1);
  const limpio = sanearValorDelPar(valor, profundidad);
  return limpio === valor ? par : `${par.slice(0, igual + 1)}${limpio}`;
}

function filtrarPares(texto: string, profundidad: number): string {
  const partes = texto.split(SEPARADORES_DE_QUERY);
  const conservados: string[] = [];
  let cambio = false;
  for (let i = 0; i < partes.length; i += 2) {
    const par = partes[i] ?? "";
    const limpio = sanearPar(par, profundidad);
    if (limpio !== par) cambio = true;
    if (limpio === undefined) continue;
    if (conservados.length > 0) conservados.push(partes[i - 1] ?? "&");
    conservados.push(limpio);
  }
  return cambio ? conservados.join("") : texto;
}

/**
 * A quien se le pregunta el nombre en la API de Meta (lib/redes/graph.ts):
 * graph.facebook.com/v27.0/<persona>. Solo el id con el que acaba la ruta: el de
 * /<pagina>/messages es del negocio, y sirve para diagnosticar.
 */
const PERSONA_DE_GRAPH = /((?:^|[\\/])v\d+\.\d+[\\/]+)\d{5,32}$/i;

/**
 * La URL con su primer ? o # codificado escrito tal cual, y lo de detras
 * decodificado las mismas veces: /buscar%3Fq%3Dpan se lee /buscar?q=pan.
 * undefined si no lleva ninguno. Codificado mas veces de las que se desanidan,
 * lo de detras no se puede revisar: queda la ruta sola, sin ?.
 */
function conSuQueryALaVista(ruta: string, resto: string): string | undefined {
  const corte = FIN_DE_RUTA_CODIFICADO.exec(ruta);
  if (!corte) return undefined;
  const base = ruta.slice(0, corte.index);
  const vueltas = (corte[1] ?? "").length / 2 + 1;
  if (vueltas > PROFUNDIDAD_MAXIMA) return base;
  let detras = ruta.slice(corte.index + corte[0].length);
  for (let vuelta = 0; vuelta < vueltas; vuelta++) detras = decodificarSeguro(detras);
  return `${base}?${detras}${resto.startsWith("?") ? `&${resto.slice(1)}` : resto}`;
}

function sanearUrlCon(url: string, sinQuery: boolean, profundidad: number): string {
  if (/^data:/i.test(url)) return url;
  const inicioFragmento = url.indexOf("#");
  const sinFragmento = inicioFragmento === -1 ? url : url.slice(0, inicioFragmento);
  const inicioQuery = sinFragmento.indexOf("?");
  const ruta = inicioQuery === -1 ? sinFragmento : sinFragmento.slice(0, inicioQuery);
  // La ruta se sanea siempre, tenga o no query: el dispositivo de Wallet va en ella.
  const base = sanearRuta(ruta).replace(PERSONA_DE_GRAPH, `$1${REDACTADO}`);
  const leida = conSuQueryALaVista(base, url.slice(ruta.length));
  if (leida !== undefined) {
    const limpia = sanearUrlCon(leida, sinQuery, profundidad);
    // Sin nada que quitar se queda como llego: ese signo puede ser parte de un nombre.
    return limpia === leida && leida.includes("?") ? `${base}${url.slice(ruta.length)}` : limpia;
  }
  if (inicioQuery === -1 && inicioFragmento === -1) return base;
  if (sinQuery || profundidad >= PROFUNDIDAD_MAXIMA || exigeSinQuery(base)) return base;
  const query = inicioQuery === -1 ? undefined : sinFragmento.slice(inicioQuery + 1);
  const fragmento = inicioFragmento === -1 ? undefined : url.slice(inicioFragmento + 1);
  const queryLimpia = query === undefined ? undefined : filtrarPares(query, profundidad);
  const fragmentoLimpio = fragmento === undefined ? undefined : filtrarPares(fragmento, profundidad);
  if (base === ruta && queryLimpia === query && fragmentoLimpio === fragmento) return url;
  return `${base}${queryLimpia ? `?${queryLimpia}` : ""}${fragmentoLimpio ? `#${fragmentoLimpio}` : ""}`;
}

function sanearConMetodo(texto: string, sinQuery: boolean, profundidad: number): string {
  const conMetodo = METODO_HTTP.exec(texto);
  if (!conMetodo) return sanearUrlCon(texto, sinQuery, profundidad);
  const resto = conMetodo[2] ?? "";
  const limpio = sanearUrlCon(resto, sinQuery, profundidad);
  return limpio === resto ? texto : `${conMetodo[1] ?? ""}${limpio}`;
}

/**
 * Una barra, tal cual o codificada (%2F, %2f, y %252F si se codifico dos veces).
 * Los cuantificadores no se anidan: cada alternativa gasta caracteres distintos.
 */
const BARRA = "(?:/|%(?:25)*2f)";
/** Una barra o varias seguidas, de cualquier forma: el router lee `//` como `/`. */
const BARRAS = `(?:${BARRA})+`;
/** El tramo termina en una barra, en ? o # (tal cual o codificados), en & o en un espacio. */
const FIN_DE_TRAMO = `(?!${BARRA}|%(?:25)*(?:3f|23))[^?#&\\s]`;
/**
 * `/comunidades/unirse/<tramo>`: el tramo es el token de una invitacion, un
 * secreto que deja entrar a una comunidad. Se reemplaza lo que haya, sea o no
 * hexadecimal, en cualquier mayuscula y con las barras codificadas (el
 * `next=` del login las lleva asi).
 *
 * Entre `comunidades`, `unirse` y el tramo puede haber varias barras, y el
 * prefijo sale tal cual llego. Delante de `comunidades` basta una: si hay mas,
 * la busqueda empieza en la ultima y las de antes quedan fuera, igual de
 * intactas. Repetir ese primer separador haria que el tiempo creciera con el
 * cuadrado de una tira larga de barras.
 *
 * Si tras el prefijo viene otro `comunidades/unirse/`, ese `comunidades` no es
 * el token: la busqueda sigue, y se reemplaza el tramo que va tras el ultimo.
 */
const TOKEN_DE_INVITACION = new RegExp(
  `(${BARRA}comunidades${BARRAS}unirse${BARRAS})(?!comunidades${BARRAS}unirse${BARRA})((?:${FIN_DE_TRAMO})+)`,
  "gi",
);
const TOKEN_YA_OCULTO = /^(?:\[token\]|%5btoken%5d)$/i;

/**
 * Cambia el token de `/comunidades/unirse/<token>` por `[token]` en cualquier
 * texto (URL absoluta o relativa, "GET /ruta", o el `next=` codificado de un
 * login). Lo que sigue al token (`/qr`, la query, el fragmento) se conserva, y
 * una segunda pasada no cambia nada.
 */
export function ocultarTokenDeInvitacion(texto: string): string {
  if (!/unirse/i.test(texto)) return texto;
  return texto.replace(TOKEN_DE_INVITACION, (completo, prefijo: string, tramo: string) =>
    TOKEN_YA_OCULTO.test(tramo) ? completo : `${prefijo}[token]`,
  );
}

/** Un caracter hexadecimal, tal cual o codificado una o mas veces: a, %61, %2561. */
const HEXADECIMAL = "(?:[\\da-f]|%(?:25)*(?:3\\d|[46][1-6]))";
/**
 * 64 caracteres hexadecimales seguidos, o mas: un token de invitacion fuera de
 * una URL, como en una cabecera con los parametros de la ruta. Sale la tira
 * entera y no solo 64: lo que va pegado delante correria la coincidencia y
 * dejaria a la vista el final del token.
 *
 * Un codigo de otra cosa justo delante (%22, %2F...) se queda donde estaba: su
 * 22 no es del token, y sin la barra un token detras de otro ya oculto dejaria
 * de parecer un tramo aparte y la segunda pasada daria otro texto. El grupo es
 * perezoso para que un codigo que si es del token (%61) entre en la tira.
 */
const HEXADECIMAL_LARGO = new RegExp(`(%(?:25)*[\\da-f]{2})??${HEXADECIMAL}{64,}`, "gi");

/** Cambia por `[token]` toda tira de 64 o mas caracteres hexadecimales. */
export function ocultarHexadecimalLargo(texto: string): string {
  return texto.replace(HEXADECIMAL_LARGO, "$1[token]");
}

/**
 * Ultimo paso de toda URL: el token que siga ahi porque la ruta llego escrita de
 * una forma que TOKEN_DE_INVITACION no reconoce (letras codificadas, segmentos
 * de punto). Una imagen incrustada (data:) se queda igual: en base64, una franja
 * lisa son muchas A seguidas, y la A tambien es hexadecimal.
 */
function sinTokenSuelto(url: string): string {
  return /^data:/i.test(url) ? url : ocultarHexadecimalLargo(url);
}

/** URL absoluta o relativa (o "METODO url") sin lo que no debe llegar a Sentry. */
export function sanearUrl(url: string): string {
  return sinTokenSuelto(sanearConMetodo(ocultarTokenDeInvitacion(url), false, 0));
}

/**
 * Una URL absoluta dentro de un texto mas largo: lo que escribe console, el
 * segundo candidato de un srcset, un style con url(...), el CSS de una hoja.
 * Una coma seguida de espacio separa candidatos de srcset; una coma pegada es
 * parte de la URL.
 */
const URL_INCRUSTADA = /(?:https?|wss?):\/\/(?:[^\s"'()<>,]|,(?!\s))+/gi;

/** El texto con cada URL absoluta que lleve dentro saneada, y lo demas tal cual. */
export function sanearUrlsIncrustadas(texto: string): string {
  return texto.includes("://") ? texto.replace(URL_INCRUSTADA, (url) => sanearUrl(url)) : texto;
}

/** La URL (o "METODO url") sin query ni fragmento. */
export function quitarQuery(url: string): string {
  return sinTokenSuelto(sanearConMetodo(ocultarTokenDeInvitacion(url), true, 0));
}

/** Query o fragmento sueltos, como `http.query`; devuelve "" si no queda nada. */
export function sanearParametros(original: string): string {
  const texto = ocultarTokenDeInvitacion(original);
  const prefijo = texto.startsWith("?") || texto.startsWith("#") ? texto.slice(0, 1) : "";
  const cuerpo = texto.slice(prefijo.length);
  const filtrado = filtrarPares(cuerpo, 0);
  if (filtrado === "" && cuerpo !== "") return "";
  return ocultarHexadecimalLargo(`${prefijo}${filtrado}`);
}
