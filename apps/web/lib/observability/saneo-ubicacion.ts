/**
 * Saneo de privacidad para Sentry: coordenadas, la busqueda del panel de
 * admin, cuerpos de peticion y cookies fuera de breadcrumbs, eventos y
 * transacciones. Funciones puras: no leen el entorno, no tocan la red y nunca
 * mutan lo que reciben (devuelven el MISMO objeto si no habia nada que quitar).
 *
 * Que se quita y por que (comprobado con los SDK instalados, 10.75.2 en web y
 * servidor y 10.43 en la app nativa):
 *
 * - En toda URL (request.url, migas navigation/fetch/xhr/http, url.full,
 *   http.target, Referer, Location, nombre de la transaccion, descripcion de
 *   los spans, contexts.nextjs.request_path...): lo que describe saneo-url.ts.
 *   Los parametros de ubicacion; la query entera de /admin/... (la busqueda
 *   del panel) y de las APIs de Supabase y Apple MapKit; y lo mismo dentro de
 *   un parametro que sea otra URL (/login?next=...). Las claves que solo
 *   llevan la query (http.query, url.query, http.fragment) salen enteras
 *   cuando la URL del mismo span o miga es de esas, vengan como texto, objeto
 *   o pares. El token de una invitacion sale como [token] tambien en el valor
 *   codificado de un parametro (?next=%2Fcomunidades%2Funirse%2F...).
 * - En un evento del panel (request.url, la transaccion, la ruta de
 *   onRequestError o la del span raiz son /admin/...) sale request.query_string
 *   entera, venga como texto, objeto o pares.
 * - Lo que @supabase/sentry-js-integration 0.3.0 adjunta de cada consulta
 *   (v8.js): `db.query` (los filtros, "gte(ubicacion_lat, 19.04)") y `db.body`
 *   en los spans, `contexts.supabase.{query,body}` en el error y `query`/`body`
 *   en sus migas. Sale el valor de las columnas de ubicacion a cualquier
 *   profundidad, ademas de lo que ya redacta sanitizeBody (saneo-supabase.ts).
 *   En los filtros sale tambien el valor de las columnas de
 *   COLUMNAS_REDACTADAS (saneo-filtros.ts).
 * - TODAS las cookies, no solo vicino_location: `request.cookies`, la cabecera
 *   `cookie` y los atributos `http.request.header.cookie*` y
 *   `http.response.header.set_cookie*` del span raiz. El SDK de servidor 10.75
 *   las adjunta aunque sendDefaultPii sea false (@sentry/core
 *   integrations/requestdata.js; @sentry/nextjs server/handleOnSpanStart.js
 *   copia cada cabecera de la peticion al span, Referer incluido), y entre
 *   ellas va la de sesion de Supabase, con el access y el refresh token.
 * - El cuerpo de la peticion (`request.data`, y `http.request.body.*` si algun
 *   dia se activa span streaming). El SDK de servidor lee el de cada peticion
 *   entrante (@sentry/core integrations/http) y lo adjunta a errores y
 *   transacciones aunque sendDefaultPii sea false. Ahi van los argumentos de
 *   las Server Actions: credenciales, direcciones, textos del chat o
 *   coordenadas.
 * - Las cabeceras con credenciales (Authorization, *token*, *secret*,
 *   api-key, csrf...) de `request.headers`: el SDK solo las filtra en los
 *   atributos del span.
 * - Las cabeceras x-vercel-ip-* (latitud, longitud, ciudad, codigo postal...
 *   por IP), en `request.headers` y como atributos del span raiz. El SDK solo
 *   borra su lista fija de cabeceras de IP (@sentry/core vendor/getIpAddress.js).
 * - Los valores de una fila que Postgres escribe en el `details` de un error
 *   ("Key (col)=(valor) already exists.", "Failing row contains (...)"), en
 *   `contexts.supabase.{details,hint}`, que las Server Actions llenan a mano:
 *   lo describe saneo-postgres.ts. Quedan la columna, la tabla y la frase.
 * - `extra`, a cualquier profundidad: coordenadas (como un cuerpo), valores
 *   de fila y, del texto libre, lo que describe saneo-extra.ts. Las acciones
 *   copian ahi el details, y supabase-js devuelve el error como objeto plano,
 *   que el SDK copia entero a `extra.__serialized__` al capturarlo
 *   (@sentry/core utils/eventbuilder.js).
 * - La cabecera next-router-state-tree, en `request.headers` y como atributo
 *   (`http.request.header.next_router_state_tree`): el router de Next la manda
 *   en cada Server Action y cada navegacion RSC con el valor de cada segmento
 *   dinamico en claro, el token de /comunidades/unirse/[token] incluido
 *   (next/dist/client/flight-data-helpers.js). Y en el valor de cualquier otra
 *   cabecera, de la peticion o de la respuesta, toda tira de 64 hexadecimales
 *   o mas sale como [token]: los parametros de la ruta (x-now-route-matches)
 *   llevan el token sin que el valor parezca URL.
 * - El nombre de una persona en lo que alguien toca: el aria-label, el title,
 *   el alt y el id con que el SDK nombra el elemento. Lo describe
 *   saneo-elementos.ts.
 *
 * No cambia QUE se reporta: sanearEvento nunca devuelve null. sanearBreadcrumb
 * solo devuelve null si el propio saneo fallara: es preferible perder la miga
 * que mandarla con la coordenada.
 *
 * Replay no pasa por estos ganchos: lo cubre saneo-replay.ts. Del texto de una
 * miga y de los argumentos de console se limpian las URLs que lleven dentro:
 * si una navegacion falla, Next escribe en la consola la direccion entera. Y
 * un error de Upstash pierde las ordenes que trae pegadas (saneo-upstash.ts).
 */

import {
  REDACTADO,
  esClaveDeUbicacion,
  pareceCoordenada,
  redactarCoordenadas,
} from "./saneo-coordenadas";
import { ATRIBUTO_CON_ELEMENTO, esDeInterfaz, sinNombreDeElemento } from "./saneo-elementos";
import { sanearExtra } from "./saneo-extra";
import { redactarDatosDeFila } from "./saneo-postgres";
import { sinOrdenesDeUpstash } from "./saneo-upstash";
import {
  antesDeQuery,
  esHostSinQuery,
  esParametroFuera,
  esUrlDeAdmin,
  exigeSinQuery,
  ocultarHexadecimalLargo,
  ocultarTokenDeInvitacion,
  pareceUrl,
  quitarQuery,
  sanearParametros,
  sanearRuta,
  sanearUrl,
  sanearUrlsIncrustadas,
} from "./saneo-url";
import { sanearFiltrosSupabase } from "./saneo-filtros";

export { sanearParametros, sanearUrl } from "./saneo-url";

/** Claves de `data` (breadcrumbs y spans) cuyo valor es una URL o una ruta con query. */
const CLAVES_CON_URL: readonly string[] = ["url", "from", "to", "http.url", "url.full", "http.target"];
/**
 * Mas las cabeceras con URL que el SDK copia como atributos del span, y
 * `transaction`, el nombre del span raiz que llevan los spans sueltos (INP).
 */
const CLAVES_URL: ReadonlySet<string> = new Set([
  ...CLAVES_CON_URL,
  "http.request.header.referer",
  "http.request.header.referrer",
  "http.response.header.location",
  "transaction",
]);
/**
 * Cualquier otra cabecera copiada como atributo (el SDK copia TODAS las de la
 * peticion y la respuesta: core utils/request.js, httpHeadersToSpanAttributes):
 * si su valor es una URL o una ruta, se sanea como tal.
 */
const CABECERA_EN_ATRIBUTO = /^http\.(?:request|response)\.header\./i;
/** Donde mirar si el span o la miga son de una URL que va sin query (admin, Supabase, MapKit). */
const CLAVES_DE_RUTA: readonly string[] = [...CLAVES_CON_URL, "url.path", "http.route", "url.template"];

/** Cookies copiadas como atributo: la cabecera entera o `...cookie.<nombre>`. */
const COOKIE_EN_ATRIBUTO = /^http\.(?:request|response)\.header\.(?:set[-_])?cookie2?(?:\..+)?$/i;
/** La cookie que manda el navegador y la que pone el servidor, en `headers`. */
const CABECERA_DE_COOKIE = /^(?:set[-_])?cookie2?$/;
/** El cuerpo como atributo: el SDK lo escribe en `http.request.body.data` con span streaming. */
const CUERPO_EN_ATRIBUTO = /^http\.request\.body(?:\..+)?$/i;
/**
 * Cabeceras con credenciales (el cron de Vercel manda su secreto en
 * Authorization). El SDK solo las filtra en los atributos del span, no en
 * `request.headers`.
 */
const CABECERA_CON_CREDENCIAL = /authorization|token|secret|signature|api[-_]?key|csrf|xsrf|session|password/i;

/**
 * Los parametros de la ruta dinamica que Vercel manda en una revalidacion
 * (nxtP<segmento>=valor&...): los mismos datos que la ruta y que la query que
 * arma la CDN (saneo-url.ts). Next los lee como respaldo (base-server.js).
 */
const CABECERA_DE_RUTA_DE_VERCEL = "x-now-route-matches";
const CABECERA_DE_RUTA_EN_ATRIBUTO = /^http\.(?:request|response)\.header\.x[-_]now[-_]route[-_]matches/i;

/** Claves cuyo valor es solo la query o solo el fragmento, con o sin `?`/`#`. */
const CLAVES_QUERY: ReadonlySet<string> = new Set([
  "http.query",
  "url.query",
  "http.fragment",
  "url.fragment",
]);

/**
 * Lo que la integracion de Supabase adjunta de una consulta: los filtros
 * (`db.query` en el span, `query` en sus migas) y el cuerpo (`db.body`, `body`).
 */
const CLAVES_DE_CONSULTA: ReadonlySet<string> = new Set(["db.query", "query"]);
const CLAVES_DE_CUERPO: ReadonlySet<string> = new Set(["db.body", "body"]);

/** Geolocalizacion por IP que Vercel agrega a cada peticion: x-vercel-ip-latitude, -city... */
const PREFIJO_CABECERA_GEO = "x-vercel-ip-";
/** La misma cabecera copiada como atributo del span raiz (el SDK cambia `-` por `_`). */
const CABECERA_GEO_EN_ATRIBUTO = /^http\.(?:request|response)\.header\.x_vercel_ip_/i;

/** Lo que Postgres escribe en un error y puede traer los valores de una fila. */
const CLAVES_DE_DETALLE: readonly string[] = ["details", "hint"];

/**
 * El arbol de rutas que el router de Next manda en cada Server Action y cada
 * navegacion RSC (prepareFlightRouterStateForRequest, en
 * next/dist/client/flight-data-helpers.js): cada segmento dinamico va como
 * [nombre, valor, tipo, null], con el valor en claro. En
 * /comunidades/unirse/[token], el token de la invitacion. Sale entero.
 */
const CABECERA_ARBOL_DE_RUTAS = "next-router-state-tree";
/** La misma cabecera como atributo del span (@sentry/core utils/request.js, httpHeadersToSpanAttributes). */
const ARBOL_DE_RUTAS_EN_ATRIBUTO = /^http\.(?:request|response)\.header\.next_router_state_tree(?:\..+)?$/i;

/** Claves de un contexto cuyo valor es una URL o una ruta con query. */
const CLAVES_CON_URL_EN_CONTEXTO: ReadonlySet<string> = new Set(["request_path", "url", "path", "href"]);
/** Contextos que guardan datos de la peticion: el respaldo no los manda. */
const CONTEXTOS_CON_DATOS: ReadonlySet<string> = new Set(["supabase"]);
/** Lo que el respaldo conserva de contexts.trace: los identificadores, sin `data`. */
const CLAVES_DE_TRAZA_SIN_DATOS: readonly string[] = [
  "trace_id",
  "span_id",
  "parent_span_id",
  "op",
  "status",
  "origin",
];

type Datos = Record<string, unknown>;

/** Lo que sanearEvento lee de un evento; el resto pasa intacto. */
export interface EventoSaneable {
  request?: unknown;
  breadcrumbs?: unknown;
  spans?: unknown;
  contexts?: unknown;
  extra?: unknown;
  transaction?: unknown;
  sdkProcessingMetadata?: unknown;
}

function esObjeto(valor: unknown): valor is Datos {
  return typeof valor === "object" && valor !== null && !Array.isArray(valor);
}

/**
 * `extra` y el details/hint de un error: sin coordenadas, ni valores de fila, ni
 * datos de una persona o llaves (saneo-extra.ts), a cualquier profundidad. Primero las coordenadas: se reconocen por el texto
 * entero ("coordinates":, SRID=) y el corte de la fila podria llevarse el
 * marcador. La redaccion de filas solo recorta, asi que no devuelve nada.
 */
function sinDatosDeFila(valor: unknown): unknown {
  return sanearExtra(redactarDatosDeFila(redactarCoordenadas(valor)));
}

/**
 * Lo que decide como se sanea el `data` de un span o una miga:
 * - hostSinQuery: su server.address es de Supabase, MapKit o Apple, asi que
 *   sus URLs van sin query aunque se escriban sin host.
 * - sinQuery: alguna de sus URLs o rutas va sin query (panel, Supabase,
 *   MapKit); entonces las claves que solo llevan la query salen enteras. Cada
 *   URL, en cambio, se sanea por su propia regla: el `to` de una navegacion
 *   que sale del panel conserva su query (sin coordenadas).
 * - delPanel: el evento es del panel de admin; los filtros de PostgREST
 *   pierden todos sus valores.
 * - tabla: `db.table` de un span de Supabase, para la regla de su tabla en
 *   COLUMNAS_REDACTADAS. Las migas no la traen.
 */
interface Ambito {
  hostSinQuery: boolean;
  sinQuery: boolean;
  delPanel: boolean;
  tabla?: string;
}

function ambitoDe(datos: Datos, delPanel: boolean): Ambito {
  const servidor = datos["server.address"];
  const hostSinQuery = typeof servidor === "string" && esHostSinQuery(servidor);
  const sinQuery =
    hostSinQuery ||
    CLAVES_DE_RUTA.some((clave) => {
      const valor = datos[clave];
      return typeof valor === "string" && exigeSinQuery(valor);
    });
  const tabla = typeof datos["db.table"] === "string" ? datos["db.table"] : undefined;
  return { hostSinQuery, sinQuery, delPanel, tabla };
}

/**
 * Los argumentos de una miga de console (data.arguments): una URL se sanea,
 * suelta o dentro de una frase, y un objeto pierde sus claves y textos de
 * ubicacion (console.error("fallo", { lat, lng })).
 */
function sanearArgumentos(argumentos: unknown): unknown {
  if (!Array.isArray(argumentos)) return argumentos;
  return sanearLista(argumentos, (original) => {
    const argumento = sinOrdenesDeUpstash(original);
    if (typeof argumento !== "string") return redactarCoordenadas(argumento);
    if (pareceCoordenada(argumento)) return REDACTADO;
    return pareceUrl(argumento) ? sanearUrl(argumento) : sanearUrlsIncrustadas(argumento);
  });
}

function sanearTextoDeDatos(clave: string, valor: string, ambito: Ambito): string | undefined {
  if (CLAVES_URL.has(clave)) return ambito.hostSinQuery ? quitarQuery(valor) : sanearUrl(valor);
  if (CLAVES_QUERY.has(clave)) {
    if (ambito.sinQuery) return undefined;
    const limpio = sanearParametros(valor);
    return limpio === "" ? undefined : limpio;
  }
  return CABECERA_EN_ATRIBUTO.test(clave) && pareceUrl(valor) ? sanearUrl(valor) : valor;
}

/** Un booleano, null o undefined no puede llevar una posicion: se conserva para diagnosticar. */
function llevaPosicion(valor: unknown): boolean {
  return valor !== null && valor !== undefined && typeof valor !== "boolean";
}

/**
 * Un texto de `data` que no es de una clave de URL ni de query: si parece una
 * coordenada se redacta, y si es una URL (lcp.url con el snapshot de Apple,
 * una ruta con lat/lng guardada por la app) se sanea como cualquier otra.
 */
function sanearTextoLibre(clave: string, valor: string, ambito: Ambito): string | undefined {
  const limpio = sanearTextoDeDatos(clave, valor, ambito);
  if (limpio === undefined) return undefined;
  if (pareceCoordenada(limpio)) return REDACTADO;
  return pareceUrl(limpio) ? sanearUrl(limpio) : limpio;
}

function sanearValor(clave: string, valor: unknown, ambito: Ambito): unknown {
  if (
    CABECERA_GEO_EN_ATRIBUTO.test(clave) ||
    CABECERA_DE_RUTA_EN_ATRIBUTO.test(clave) ||
    COOKIE_EN_ATRIBUTO.test(clave) ||
    CUERPO_EN_ATRIBUTO.test(clave) ||
    ARBOL_DE_RUTAS_EN_ATRIBUTO.test(clave)
  ) {
    return undefined;
  }
  if (CLAVES_DE_CONSULTA.has(clave)) {
    return sanearFiltrosSupabase(valor, { tabla: ambito.tabla, todos: ambito.delPanel });
  }
  if (CLAVES_DE_CUERPO.has(clave)) return redactarCoordenadas(valor);
  if (clave === "arguments") return sanearArgumentos(valor);
  // Las URLs y queries conocidas se sanean por su regla (Location de una
  // redireccion lleva la palabra "location" y debe conservar su ruta).
  if (typeof valor === "string" && (CLAVES_URL.has(clave) || CLAVES_QUERY.has(clave))) {
    return sanearTextoDeDatos(clave, valor, ambito);
  }
  // La query como objeto o como pares sigue la regla del texto: sale entera
  // si la URL va sin query y si no, se sanea parametro por parametro. Y como
  // todo objeto de `data`, sin coordenadas a ninguna profundidad.
  if (CLAVES_QUERY.has(clave) && typeof valor === "object" && valor !== null) {
    return ambito.sinQuery ? undefined : redactarCoordenadas(sanearQueryString(valor));
  }
  // Cualquier otra clave de ubicacion (latitude, center, vicino_location,
  // radio, zona...) pierde su valor: numero, texto, objeto o lista. Asi
  // tambien lo que la app o una integracion ponga en una miga o un span.
  if (esClaveDeUbicacion(clave) && llevaPosicion(valor)) return REDACTADO;
  if (typeof valor === "string") return sanearTextoLibre(clave, valor, ambito);
  // Objetos y listas anidados: las mismas reglas que un cuerpo de peticion.
  return redactarCoordenadas(valor);
}

/** Un atributo de cabecera pierde ademas toda tira de 64 hexadecimales o mas (el token, fuera de una URL). */
function sanearValorDeDatos(clave: string, valor: unknown, ambito: Ambito): unknown {
  if (typeof valor === "string" && ATRIBUTO_CON_ELEMENTO.test(clave)) return sinNombreDeElemento(valor);
  const limpio = sanearValor(clave, valor, ambito);
  return CABECERA_EN_ATRIBUTO.test(clave) ? sinHexadecimalLargo(limpio) : limpio;
}

/**
 * `data` de un breadcrumb o de un span; una clave que queda vacia se omite.
 * Object.fromEntries define propiedades propias: una clave "__proto__" no
 * pasa por el setter del prototipo.
 */
function sanearDatos(datos: Datos, delPanel: boolean): Datos {
  const ambito = ambitoDe(datos, delPanel);
  const salida: Array<[string, unknown]> = [];
  let cambio = false;
  for (const [clave, valor] of Object.entries(datos)) {
    const limpio = sanearValorDeDatos(clave, valor, ambito);
    if (limpio !== valor) cambio = true;
    if (limpio !== undefined) salida.push([clave, limpio]);
  }
  return cambio ? Object.fromEntries(salida) : datos;
}

function sanearMiga<T extends object>(miga: T, delPanel: boolean): T {
  const datos: unknown = "data" in miga ? miga.data : undefined;
  const texto: unknown = "message" in miga ? miga.message : undefined;
  const nombraElemento = "category" in miga && esDeInterfaz(miga.category);
  const data = esObjeto(datos) ? sanearDatos(datos, delPanel) : datos;
  const message = typeof texto === "string"
    ? sanearUrlsIncrustadas(sinOrdenesDeUpstash(nombraElemento ? sinNombreDeElemento(texto) : texto))
    : texto;
  if (data === datos && message === texto) return miga;
  return { ...miga, ...(data !== datos && { data }), ...(message !== texto && { message }) };
}

/**
 * Para `beforeBreadcrumb`. Cubre navigation (from/to), fetch y xhr (url) del
 * navegador, http del servidor (url, http.query, http.fragment), las migas de
 * la integracion de Supabase (query, body) y el texto y los argumentos de console.
 */
export function sanearBreadcrumb<T extends object>(breadcrumb: T): T | null {
  try {
    return sanearMiga(breadcrumb, false);
  } catch {
    return null;
  }
}

function sanearLista(lista: unknown, sanear: (elemento: unknown) => unknown): unknown {
  if (!Array.isArray(lista)) return lista;
  let cambio = false;
  const salida = lista.map((elemento: unknown) => {
    const limpio = sanear(elemento);
    if (limpio !== elemento) cambio = true;
    return limpio;
  });
  return cambio ? salida : lista;
}

/**
 * El valor de un parametro de la query, saneado. El token de una invitacion
 * sale como [token] aunque el valor no parezca URL: el login guarda a donde
 * volver codificado (?next=%2Fcomunidades%2Funirse%2F...). Y si es otra URL
 * (?next=/admin/...), se sanea como tal.
 */
function sanearValorDeQuery(valor: unknown): unknown {
  if (typeof valor !== "string") return valor;
  const oculto = ocultarTokenDeInvitacion(valor);
  return pareceUrl(oculto) ? sanearUrl(oculto) : oculto;
}

function sanearQueryComoObjeto(datos: Datos): Datos {
  let cambio = false;
  const salida: Array<[string, unknown]> = [];
  for (const [clave, valor] of Object.entries(datos)) {
    if (esParametroFuera(clave)) {
      cambio = true;
      continue;
    }
    const limpio = sanearValorDeQuery(valor);
    if (limpio !== valor) cambio = true;
    salida.push([clave, limpio]);
  }
  return cambio ? Object.fromEntries(salida) : datos;
}

function sanearQueryComoPares(pares: readonly unknown[]): readonly unknown[] {
  let cambio = false;
  const salida: unknown[] = [];
  for (const par of pares) {
    if (!Array.isArray(par) || typeof par[0] !== "string") {
      salida.push(par);
      continue;
    }
    if (esParametroFuera(par[0])) {
      cambio = true;
      continue;
    }
    const limpio = sanearValorDeQuery(par[1]);
    if (limpio !== par[1]) cambio = true;
    salida.push(limpio === par[1] ? par : [par[0], limpio, ...par.slice(2)]);
  }
  return cambio ? salida : pares;
}

function sanearQueryString(query: unknown): unknown {
  if (typeof query === "string") {
    const limpia = sanearParametros(query);
    return limpia === "" && query !== "" ? undefined : limpia;
  }
  if (Array.isArray(query)) return sanearQueryComoPares(query);
  return esObjeto(query) ? sanearQueryComoObjeto(query) : query;
}

/** El valor de una cabecera, texto o lista de textos, sin tiras de 64 hexadecimales o mas. */
function sinHexadecimalLargo(valor: unknown): unknown {
  if (typeof valor === "string") return ocultarHexadecimalLargo(valor);
  return sanearLista(valor, (elemento) =>
    typeof elemento === "string" ? ocultarHexadecimalLargo(elemento) : elemento,
  );
}

/**
 * Referer, y cualquier otra cabecera cuyo valor sea una URL o una ruta
 * (x-forwarded-uri...). En todas, el token fuera de una URL sale como [token].
 */
function sanearCabecera(valor: unknown): unknown {
  return sinHexadecimalLargo(typeof valor === "string" && pareceUrl(valor) ? sanearUrl(valor) : valor);
}

/**
 * Fuera enteras: las cookies de ida y de vuelta, las que llevan credenciales, la
 * geolocalizacion por IP de Vercel, los parametros de ruta de una revalidacion
 * y el arbol de rutas de Next.
 */
function esCabeceraFuera(nombre: string): boolean {
  const minusculas = nombre.trim().toLowerCase();
  return (
    CABECERA_DE_COOKIE.test(minusculas) ||
    minusculas === CABECERA_DE_RUTA_DE_VERCEL ||
    minusculas === CABECERA_ARBOL_DE_RUTAS ||
    CABECERA_CON_CREDENCIAL.test(minusculas) ||
    minusculas.startsWith(PREFIJO_CABECERA_GEO)
  );
}

function sanearCabeceras(cabeceras: Datos): Datos {
  let cambio = false;
  const salida: Array<[string, unknown]> = [];
  for (const [nombre, valor] of Object.entries(cabeceras)) {
    if (esCabeceraFuera(nombre)) {
      cambio = true;
      continue;
    }
    const limpio = sanearCabecera(valor);
    if (limpio !== valor) cambio = true;
    salida.push([nombre, limpio]);
  }
  return cambio ? Object.fromEntries(salida) : cabeceras;
}

/** En un evento del panel la query_string sale entera: cualquier parametro apunta a una cuenta. */
function sanearRequest(request: unknown, delPanel: boolean): unknown {
  if (!esObjeto(request)) return request;
  const cambios: Datos = {};
  if (typeof request.url === "string") {
    const url = sanearUrl(request.url);
    if (url !== request.url) cambios.url = url;
  }
  if ("query_string" in request) {
    const query = delPanel ? undefined : sanearQueryString(request.query_string);
    if (query !== request.query_string) cambios.query_string = query;
  }
  if (esObjeto(request.headers)) {
    const cabeceras = sanearCabeceras(request.headers);
    if (cabeceras !== request.headers) cambios.headers = cabeceras;
  }
  // Ni cookies (la de sesion lleva los tokens) ni cuerpo (argumentos de las Server Actions).
  if (request.cookies !== undefined) cambios.cookies = undefined;
  if (request.data !== undefined) cambios.data = undefined;
  return Object.keys(cambios).length === 0 ? request : { ...request, ...cambios };
}

/**
 * La descripcion sigue la regla de la URL del propio span: si su http.url o
 * url.full es de Supabase, del panel o de MapKit, sale sin query aunque la
 * descripcion no lo diga por si sola.
 */
function sanearSpan(span: unknown, delPanel: boolean): unknown {
  if (!esObjeto(span)) return span;
  const cambios: Datos = {};
  const sinQuery = esObjeto(span.data) && ambitoDe(span.data, delPanel).sinQuery;
  if (esObjeto(span.data)) {
    const datos = sanearDatos(span.data, delPanel);
    if (datos !== span.data) cambios.data = datos;
  }
  if (typeof span.description === "string") {
    const texto = esDeInterfaz(span.op) ? sinNombreDeElemento(span.description) : span.description;
    const descripcion = sinQuery ? quitarQuery(texto) : sanearUrl(texto);
    if (descripcion !== span.description) cambios.description = descripcion;
  }
  return Object.keys(cambios).length === 0 ? span : { ...span, ...cambios };
}

/**
 * Para `beforeSendSpan`: los spans que se mandan sueltos, fuera de una
 * transaccion (INP y los demas web vitals del navegador), no pasan por
 * beforeSendTransaction. Los que van dentro de una se sanean dos veces, sin
 * cambio. Nunca null: si el saneo falla, el span sale sin datos.
 */
export function sanearSpanEnviado<T extends object>(span: T): T {
  try {
    return sanearSpan(span, false) as T;
  } catch {
    return { ...span, data: {}, description: undefined };
  }
}

/**
 * Las claves con URL de un contexto; en `trace`, los atributos del span raiz;
 * en `supabase`, los filtros y el cuerpo de la consulta que fallo y los
 * valores de fila de su details y su hint.
 */
function sanearContexto(nombre: string, contexto: unknown, delPanel: boolean): unknown {
  if (!esObjeto(contexto)) return contexto;
  const cambios: Datos = {};
  for (const clave of CLAVES_CON_URL_EN_CONTEXTO) {
    const valor = contexto[clave];
    if (typeof valor !== "string") continue;
    const limpio = sanearUrl(valor);
    if (limpio !== valor) cambios[clave] = limpio;
  }
  // Un contexto con una peticion o una respuesta (contexts.response) sigue la regla de `request`.
  if (esObjeto(contexto.headers)) {
    const cabeceras = sanearCabeceras(contexto.headers);
    if (cabeceras !== contexto.headers) cambios.headers = cabeceras;
  }
  if (contexto.cookies !== undefined) cambios.cookies = undefined;
  if (nombre === "trace" && esObjeto(contexto.data)) {
    const datos = sanearDatos(contexto.data, delPanel);
    if (datos !== contexto.data) cambios.data = datos;
  }
  if (nombre === "supabase") {
    // El error no trae la tabla: solo cuentan los nombres de columna.
    const consulta = sanearFiltrosSupabase(contexto.query, { todos: delPanel });
    if (consulta !== contexto.query) cambios.query = consulta;
    const cuerpo = redactarCoordenadas(contexto.body);
    if (cuerpo !== contexto.body) cambios.body = cuerpo;
    for (const clave of CLAVES_DE_DETALLE) {
      const detalle = sinDatosDeFila(contexto[clave]);
      if (detalle !== contexto[clave]) cambios[clave] = detalle;
    }
  }
  return Object.keys(cambios).length === 0 ? contexto : { ...contexto, ...cambios };
}

/**
 * `contexts.trace.data` lleva los atributos del span raiz (url.full,
 * http.target, cabeceras...) y `contexts.nextjs.request_path` la ruta con query
 * de todo error que pasa por onRequestError.
 */
function sanearContextos(contextos: unknown, delPanel: boolean): unknown {
  if (!esObjeto(contextos)) return contextos;
  let cambio = false;
  const salida = Object.entries(contextos).map(([nombre, contexto]): [string, unknown] => {
    const limpio = sanearContexto(nombre, contexto, delPanel);
    if (limpio !== contexto) cambio = true;
    return [nombre, limpio];
  });
  return cambio ? Object.fromEntries(salida) : contextos;
}

/**
 * El contexto de muestreo dinamico: createEventEnvelopeHeaders (@sentry/core)
 * lo copia de sdkProcessingMetadata a la cabecera `trace` del sobre, con el
 * nombre del span raiz en `transaction`, sin pasar por el resto del evento.
 * Lo demas de sdkProcessingMetadata no sale del SDK: se borra antes de enviar.
 */
function sanearMetadatos(metadatos: unknown, sanearNombre: (nombre: string) => string): unknown {
  if (!esObjeto(metadatos) || !esObjeto(metadatos.dynamicSamplingContext)) return metadatos;
  const contexto = metadatos.dynamicSamplingContext;
  if (typeof contexto.transaction !== "string") return metadatos;
  const transaccion = sanearNombre(contexto.transaction);
  if (transaccion === contexto.transaction) return metadatos;
  return { ...metadatos, dynamicSamplingContext: { ...contexto, transaction: transaccion } };
}

function esTextoDelPanel(valor: unknown): boolean {
  return typeof valor === "string" && esUrlDeAdmin(valor);
}

/**
 * El evento es de una pagina o una accion del panel de admin. Sirve cualquier
 * pista: request.url, el nombre de la transaccion, la ruta de onRequestError o
 * la ruta del span raiz, porque request.url no siempre viene.
 */
function esEventoDelPanel(evento: EventoSaneable): boolean {
  const request = esObjeto(evento.request) ? evento.request : {};
  const contextos = esObjeto(evento.contexts) ? evento.contexts : {};
  const nextjs = esObjeto(contextos.nextjs) ? contextos.nextjs : {};
  const traza = esObjeto(contextos.trace) && esObjeto(contextos.trace.data) ? contextos.trace.data : {};
  return [
    request.url,
    evento.transaction,
    nextjs.request_path,
    nextjs.router_path,
    ...CLAVES_DE_RUTA.map((clave) => traza[clave]),
  ].some(esTextoDelPanel);
}

/**
 * Para `beforeSend` y `beforeSendTransaction`: request (url, query_string,
 * Referer; sin cookies, sin cuerpo y sin cabeceras x-vercel-ip-*),
 * breadcrumbs, spans, los datos del span raiz, las claves con URL de los
 * contextos (nextjs.request_path), el contexto de Supabase (filtros, cuerpo y
 * los valores de fila del details y el hint), `extra`, el nombre de la
 * transaccion y el del contexto de muestreo. En un evento del panel, ademas,
 * ni la query_string ni el valor de ningun filtro de PostgREST.
 */
export function sanearEvento<T extends EventoSaneable>(evento: T): T {
  try {
    const delPanel = esEventoDelPanel(evento);
    const cambios: EventoSaneable = {};
    const request = sanearRequest(evento.request, delPanel);
    if (request !== evento.request) cambios.request = request;
    const breadcrumbs = sanearLista(evento.breadcrumbs, (miga) => (esObjeto(miga) ? sanearMiga(miga, delPanel) : miga));
    if (breadcrumbs !== evento.breadcrumbs) cambios.breadcrumbs = breadcrumbs;
    const spans = sanearLista(evento.spans, (span) => sanearSpan(span, delPanel));
    if (spans !== evento.spans) cambios.spans = spans;
    const contextos = sanearContextos(evento.contexts, delPanel);
    if (contextos !== evento.contexts) cambios.contexts = contextos;
    const extra = sinDatosDeFila(evento.extra);
    if (extra !== evento.extra) cambios.extra = extra;
    if (typeof evento.transaction === "string") {
      const transaccion = sanearUrl(evento.transaction);
      if (transaccion !== evento.transaction) cambios.transaction = transaccion;
    }
    const metadatos = sanearMetadatos(evento.sdkProcessingMetadata, sanearUrl);
    if (metadatos !== evento.sdkProcessingMetadata) cambios.sdkProcessingMetadata = metadatos;
    return Object.keys(cambios).length === 0 ? evento : { ...evento, ...cambios };
  } catch {
    return sinPartesDeRiesgo(evento);
  }
}

/** Un paso del respaldo: si revienta, ese dato se omite y los demas siguen. */
function oOmitir<V>(calcular: () => V): V | undefined {
  try {
    return calcular();
  } catch {
    return undefined;
  }
}

function trazaSinDatos(traza: unknown): Datos | undefined {
  if (!esObjeto(traza)) return undefined;
  return Object.fromEntries(
    CLAVES_DE_TRAZA_SIN_DATOS.filter((clave) => traza[clave] !== undefined).map((clave) => [clave, traza[clave]]),
  );
}

function contextoSinUrl(contexto: unknown): unknown {
  if (!esObjeto(contexto)) return undefined;
  return Object.keys(contexto).some((clave) => CLAVES_CON_URL_EN_CONTEXTO.has(clave)) ? undefined : contexto;
}

/**
 * Sin `data` en la traza, sin los contextos con una clave de URL
 * (nextjs.request_path) y sin el de Supabase (filtros y cuerpo).
 */
function contextosSinUrl(contextos: unknown): Datos | undefined {
  if (!esObjeto(contextos)) return undefined;
  const salida: Array<[string, unknown]> = [];
  for (const nombre of Object.keys(contextos)) {
    if (CONTEXTOS_CON_DATOS.has(nombre)) continue;
    const contexto = oOmitir(() =>
      nombre === "trace" ? trazaSinDatos(contextos[nombre]) : contextoSinUrl(contextos[nombre]),
    );
    if (contexto !== undefined) salida.push([nombre, contexto]);
  }
  return Object.fromEntries(salida);
}

/** Para el respaldo: la ruta sin query y sin el dispositivo de Wallet, sin pasar por el saneo completo. */
function nombreSinQuery(nombre: unknown): unknown {
  return typeof nombre === "string" ? sanearRuta(antesDeQuery(nombre)) : nombre;
}

/**
 * Lo unico que el ultimo respaldo copia del evento, campo por campo: lo que
 * identifica el error y su version, nada de la peticion ni de la pagina.
 */
const CLAVES_DEL_EVENTO_MINIMO: readonly string[] = [
  "event_id",
  "type",
  "level",
  "platform",
  "timestamp",
  "start_timestamp",
  "release",
  "environment",
  "dist",
  "exception",
  "message",
  "logger",
  "sdk",
  "fingerprint",
];

/**
 * Si ni el respaldo puede copiar el evento (un getter que revienta), sale lo
 * minimo, leido campo por campo. Nunca el evento tal cual.
 */
function eventoMinimo<T extends EventoSaneable>(evento: T): T {
  const original = evento as Record<string, unknown>;
  const salida: Array<[string, unknown]> = [];
  for (const clave of CLAVES_DEL_EVENTO_MINIMO) {
    const valor = oOmitir(() => original[clave]);
    if (valor !== undefined) salida.push([clave, valor]);
  }
  const transaccion = oOmitir(() => nombreSinQuery(evento.transaction));
  if (typeof transaccion === "string") salida.push(["transaction", transaccion]);
  const traza = oOmitir(() => (esObjeto(evento.contexts) ? trazaSinDatos(evento.contexts.trace) : undefined));
  if (traza !== undefined) salida.push(["contexts", { trace: traza }]);
  return Object.fromEntries(salida) as unknown as T;
}

/**
 * Nunca null: el evento se reporta igual, sin las partes que podian llevar la
 * coordenada, la busqueda del panel o los valores de una fila (request,
 * breadcrumbs, spans, extra, la data de la traza, los contextos con URL o con
 * la consulta de Supabase y la query del nombre de la transaccion).
 */
function sinPartesDeRiesgo<T extends EventoSaneable>(evento: T): T {
  try {
    const contexts = oOmitir(() => contextosSinUrl(evento.contexts));
    const transaction = oOmitir(() => nombreSinQuery(evento.transaction));
    const sdkProcessingMetadata = oOmitir(() =>
      sanearMetadatos(evento.sdkProcessingMetadata, (nombre) => String(nombreSinQuery(nombre))),
    );
    return {
      ...evento,
      request: undefined,
      breadcrumbs: undefined,
      spans: undefined,
      extra: undefined,
      contexts,
      transaction,
      sdkProcessingMetadata,
    };
  } catch {
    // Ni copiarlo se puede: sale lo minimo, nunca el evento tal cual.
    return eventoMinimo(evento);
  }
}
