/**
 * Que cuenta como ubicacion y como se redacta dentro de cuerpos, consultas de
 * PostgREST y grabaciones de Replay. Funciones puras: no mutan lo que reciben
 * y devuelven el MISMO valor si no habia nada que quitar.
 *
 * Por que por PALABRAS y no con una lista cerrada de claves: la lista de la
 * primera version (lat, user_lat, p_lat, ubicacion_geo...) se quedaba corta en
 * cuanto aparecia p_user_lat (get_ranking_hiperlocal), request_lat
 * (create_purchase_request_v2), coverage_center o el p_query de
 * search_map_publications_v1, que lleva bounds {west, south, east, north},
 * center {lat, lng} y radius_meters ANIDADOS. Una clave se parte en palabras
 * (snake_case, camelCase, guiones, puntos) y basta con que una sea de
 * ubicacion. El radio tambien sale: junto al centro describe la zona exacta
 * que la persona estaba mirando.
 */

export const REDACTADO = "[redactado]";

const PALABRAS_DE_UBICACION: ReadonlySet<string> = new Set([
  "lat",
  "lng",
  "lon",
  "latlng",
  "latlon",
  "lnglat",
  "latitude",
  "longitude",
  "latitud",
  "longitud",
  "geo",
  "geom",
  "geog",
  "geometry",
  "geography",
  "geojson",
  "geopoint",
  "geoloc",
  "geolocation",
  "geolocalizacion",
  "geoposition",
  "wkt",
  "ewkt",
  "wkb",
  "ewkb",
  "point",
  "punto",
  "coord",
  "coords",
  "coordinate",
  "coordinates",
  "coordenada",
  "coordenadas",
  "center",
  "centre",
  "centro",
  "location",
  "ubicacion",
  "ubicaciones",
  "localizacion",
  "geohash",
  "zona",
  "region",
  "viewport",
  "bounds",
  "bbox",
  "west",
  "south",
  "east",
  "north",
  "northeast",
  "northwest",
  "southeast",
  "southwest",
  "radius",
  "radio",
]);

/**
 * WKT y EWKT de PostGIS al inicio del texto: "SRID=4326;POINT(-98.2 19.0)",
 * "POINT Z (...)", "POLYGON((...))" o "... EMPTY".
 */
const WKT =
  /^\s*(?:srid\s*=\s*\d+\s*;\s*)?(?:multi)?(?:point|linestring|polygon|geometrycollection|circularstring|compoundcurve|curvepolygon|triangle|tin|polyhedralsurface)\s*(?:zm|z|m)?\s*(?:\(|empty\b)/i;
/** Un prefijo SRID en cualquier parte basta: no hay otro motivo para escribirlo. */
const SRID = /\bsrid\s*=\s*\d+\s*;/i;
/**
 * EWKB en hexadecimal, como PostgREST devuelve una columna geography: orden de
 * bytes (00/01), tipo de geometria 1-7 con o sin la bandera de SRID y despues
 * coordenadas. Un hash cualquiera no empieza asi.
 */
const EWKB =
  /^(?:01(?:0[1-7]000000|0[1-7]000020[\da-f]{8})|00(?:0000000[1-7]|2000000[1-7][\da-f]{8}))(?:[\da-f]{2})+$/i;
const LARGO_MINIMO_EWKB = 42;
/** GeoJSON serializado: {"type":"Point","coordinates":[...]}. */
const GEOJSON = /"coordinates"\s*:/;
/** Un par suelto "19.0414,-98.2063" o "-98.2063 19.0414", con 3 decimales o mas cada uno. */
const PAR_DE_COORDENADAS = /^\s*\(?\s*-?\d{1,3}\.\d{3,}\s*[,\s]\s*-?\d{1,3}\.\d{3,}\s*\)?\s*$/;

/** Mas hondo que esto un cuerpo o una consulta no se recorre: se redacta entero. */
const PROFUNDIDAD_MAXIMA = 64;

const LOGICA_POSTGREST = /^(?:(?:[\w]+\.)*(?:not\.)?(?:or|and))$/i;

function palabrasDe(clave: string): string[] {
  return clave
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/([a-z\d])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z\d]+/)
    .map((palabra) => palabra.replace(/\d+$/, ""))
    .filter(Boolean);
}

/** lat, p_user_lat, centroLng, coverage_center, bounds, radius_meters, data-lat... */
export function esClaveDeUbicacion(clave: string): boolean {
  return palabrasDe(clave).some((palabra) => PALABRAS_DE_UBICACION.has(palabra));
}

/** WKT, EWKT, EWKB, GeoJSON serializado o un par "lat,lng". */
export function pareceCoordenada(texto: string): boolean {
  if (WKT.test(texto) || SRID.test(texto) || GEOJSON.test(texto) || PAR_DE_COORDENADAS.test(texto)) return true;
  return texto.length >= LARGO_MINIMO_EWKB && EWKB.test(texto);
}

/** Un booleano, null o undefined no puede llevar una posicion: sirve para diagnosticar. */
function llevaDato(valor: unknown): boolean {
  return valor !== null && valor !== undefined && typeof valor !== "boolean";
}

function decimales(numero: number): number {
  return /\.(\d+)$/.exec(String(numero))?.[1]?.length ?? 0;
}

function esGrado(valor: unknown): boolean {
  return typeof valor === "number" && Number.isFinite(valor) && Math.abs(valor) <= 180 && decimales(valor) >= 3;
}

/**
 * [-98.2063, 19.0414] bajo una clave cualquiera, como en GeoJSON: dos numeros
 * que caben en grados con tres decimales o mas (un precio lleva dos), y si
 * hay un tercero, la altura.
 */
function pareceParDeGrados(lista: readonly unknown[]): boolean {
  if (lista.length < 2 || lista.length > 3) return false;
  const altura = lista[2];
  if (lista.length === 3 && !(typeof altura === "number" && Number.isFinite(altura))) return false;
  return esGrado(lista[0]) && esGrado(lista[1]);
}

function redactarLista(lista: readonly unknown[], profundidad: number): unknown {
  if (pareceParDeGrados(lista)) return REDACTADO;
  let cambio = false;
  const salida = lista.map((elemento) => {
    const limpio = redactar(elemento, profundidad + 1);
    if (limpio !== elemento) cambio = true;
    return limpio;
  });
  return cambio ? salida : lista;
}

/** Object.fromEntries define propiedades propias: una clave "__proto__" no toca el prototipo. */
function redactarObjeto(objeto: Record<string, unknown>, profundidad: number): Record<string, unknown> {
  let cambio = false;
  const salida = Object.entries(objeto).map(([clave, valor]): [string, unknown] => {
    const limpio = esClaveDeUbicacion(clave) && llevaDato(valor) ? REDACTADO : redactar(valor, profundidad + 1);
    if (limpio !== valor) cambio = true;
    return [clave, limpio];
  });
  return cambio ? Object.fromEntries(salida) : objeto;
}

function redactar(valor: unknown, profundidad: number): unknown {
  if (typeof valor === "string") return pareceCoordenada(valor) ? REDACTADO : valor;
  if (typeof valor !== "object" || valor === null) return valor;
  if (profundidad >= PROFUNDIDAD_MAXIMA) return REDACTADO;
  if (Array.isArray(valor)) return redactarLista(valor, profundidad);
  return redactarObjeto(valor as Record<string, unknown>, profundidad);
}

/**
 * Para cuerpos de peticion y argumentos de RPC a cualquier profundidad: el
 * valor de una clave de ubicacion (objetos y listas incluidos) y cualquier
 * texto que parezca coordenada salen como REDACTADO.
 */
export function redactarCoordenadas(valor: unknown): unknown {
  return redactar(valor, 0);
}

/**
 * Las condiciones de un arbol or()/and() de PostgREST empiezan por la columna:
 * "ubicacion_lat.gte.19.0", "and(lat.gte.1,lat.lte.2)".
 */
function arbolMencionaUbicacion(arbol: string): boolean {
  if (pareceCoordenada(arbol) || SRID.test(arbol)) return true;
  return arbol
    .split(/[(),]/)
    .map((condicion) => condicion.trim().replace(/^not\./i, "").split(".")[0] ?? "")
    .some((columna) => columna !== "" && esClaveDeUbicacion(columna));
}

/** is.null, not.is.null, eq.null...: comprobar un nulo no lleva dato y sirve para diagnosticar. */
const VALOR_SIN_DATO = /^(?:not\.)?(?:(?:is|eq|neq)\.)?null$/i;

/**
 * El nombre de columna de un trozo de filtro: sin la ruta JSON
 * ("ai_analysis_raw->>nombre"), sin un cast, sin comillas ni espacios.
 */
function nombreDeColumna(trozo: string): string {
  return (trozo.split("->")[0] ?? "").split("::")[0]?.replace(/"/g, "").trim() ?? "";
}

/**
 * Si algun trozo del texto nombra una columna redactada: la columna de
 * "eq(tabla.columna, ...)" con su tabla delante, o cualquier condicion de un
 * arbol "or(col.op.valor,and(...))", tambien con tabla delante. Revisar todos
 * los trozos solo puede tachar de mas, nunca dejar pasar.
 */
function mencionaColumna(texto: string, esColumnaRedactada: EsColumnaRedactada): boolean {
  return texto.split(/[(),.]/).some((trozo) => {
    const nombre = nombreDeColumna(trozo);
    return nombre !== "" && esColumnaRedactada(nombre);
  });
}

interface ReglaDeFiltro {
  todos: boolean;
  esColumnaRedactada: EsColumnaRedactada;
}

/**
 * Una entrada de `db.query` como la arma @supabase/sentry-js-integration 0.3.0
 * (common.js, translateFiltersIntoMethods): "select(...)", "gte(columna, valor)"
 * o el arbol "or(col.op.valor,...)". Con `todos`, sale el valor de cualquier
 * filtro, no solo el de ubicacion.
 *
 * Un and=(...) no llega como arbol: la integracion lo parte por el primer
 * punto y deja "filter(and, op.valor,col.op.valor))", con la primera columna
 * perdida. Como no se puede saber cual era, su valor sale siempre.
 */
function sanearFiltro(filtro: string, { todos, esColumnaRedactada }: ReglaDeFiltro): string {
  if (/^select\(/i.test(filtro)) return filtro;
  const partes = /^([^()]*)\(([\s\S]*)\)$/.exec(filtro);
  if (!partes) return todos || pareceCoordenada(filtro) ? REDACTADO : filtro;
  const metodo = partes[1] ?? "";
  const dentro = partes[2] ?? "";
  const coma = dentro.indexOf(", ");
  if (LOGICA_POSTGREST.test(metodo) || coma === -1) {
    const tachar = todos || arbolMencionaUbicacion(dentro) || mencionaColumna(dentro, esColumnaRedactada);
    return tachar ? `${metodo}(${REDACTADO})` : filtro;
  }
  const columna = dentro.slice(0, coma);
  const valor = dentro.slice(coma + 2);
  if (todos && valor === "") return filtro;
  const redactada =
    valor !== "" &&
    (LOGICA_POSTGREST.test(columna.trim()) ||
      (mencionaColumna(columna, esColumnaRedactada) && !VALOR_SIN_DATO.test(valor.trim())));
  const tachar = todos || redactada || esClaveDeUbicacion(columna) || pareceCoordenada(valor);
  return tachar ? `${metodo}(${columna}, ${REDACTADO})` : filtro;
}

/** Recibe el nombre limpio (sin tabla, ruta JSON ni comillas) tal como viene en la consulta. */
export type EsColumnaRedactada = (columna: string) => boolean;

/**
 * `todos`: en un evento del panel de admin sale el valor de TODOS los filtros.
 * `esColumnaRedactada`: columnas cuyo valor tampoco sale aunque no sean de
 * ubicacion (las de COLUMNAS_REDACTADAS, saneo-supabase.ts).
 */
export interface OpcionesDeConsulta {
  todos?: boolean;
  esColumnaRedactada?: EsColumnaRedactada;
}

const NINGUNA_COLUMNA: EsColumnaRedactada = () => false;

/**
 * `db.query` (atributo del span) y `query` (contexts.supabase y migas): la
 * columna y el operador se quedan; el valor de una columna de ubicacion no.
 * "gte(ubicacion_lat, 19.04)" -> "gte(ubicacion_lat, [redactado])". Los
 * argumentos de una RPC por GET llegan aqui como "filter(p_lat, 0414)". En el
 * panel de admin cualquier filtro puede llevar lo que se busco sobre otra
 * persona (un .ilike("email", ...)), asi que con `todos` no queda ningun valor.
 */
export function sanearConsultaPostgrest(consulta: unknown, opciones: OpcionesDeConsulta = {}): unknown {
  if (!Array.isArray(consulta)) return consulta;
  const regla: ReglaDeFiltro = {
    todos: opciones.todos === true,
    esColumnaRedactada: opciones.esColumnaRedactada ?? NINGUNA_COLUMNA,
  };
  let cambio = false;
  const salida = consulta.map((filtro: unknown) => {
    const limpio = typeof filtro === "string" ? sanearFiltro(filtro, regla) : redactarCoordenadas(filtro);
    if (limpio !== filtro) cambio = true;
    return limpio;
  });
  return cambio ? salida : consulta;
}
