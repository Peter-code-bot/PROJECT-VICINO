/**
 * Cliente de Supabase para pruebas: supabase-js DE VERDAD con un `fetch` que
 * contesta como PostgREST.
 *
 * Por que no un objeto con .from().select()... inventado: los fallos que esto
 * vigila viven justo en supabase-js. `.single()` con 0 filas no devuelve null:
 * PostgREST contesta 406 PGRST116 ("Cannot coerce the result to a single JSON
 * object") y, con `.throwOnError()`, postgrest-js LANZA un PostgrestError. Un
 * doble que devolviera `{ data: null }` daria por bueno exactamente el codigo
 * que fallaba en produccion.
 *
 * Lo que contesta el fetch:
 *   - GET /rest/v1/<tabla>: las filas configuradas (respeta `limit`, NO aplica
 *     los filtros: la prueba configura las filas que la consulta devolveria).
 *     Con Accept de objeto (lo que pide `.single()`), una fila o 406 PGRST116.
 *   - HEAD: el recuento en content-range. Sin cuerpo tampoco cuando falla.
 *   - POST /rest/v1/rpc/<nombre>: lo que diga el manejador configurado (respeta
 *     `offset` y `limit`, NO reordena), o 42703 si `order` usa una columna que no
 *     va en `select`. Si devuelve filas y se pidio `.single()`, una fila o 406.
 * Nunca sale a la red.
 */
import { createClient } from "@supabase/supabase-js";

export type Fila = Record<string, unknown>;
export interface RespuestaFalsa {
  status: number;
  body: unknown;
}

export interface OpcionesSupabaseFalso {
  /** null = invitado (auth.getUser devuelve AuthSessionMissingError). */
  usuario: { id: string; email?: string } | null;
  /** Tabla -> sus filas, o cuales segun la consulta. */
  tablas?: Record<string, Fila[] | ((url: URL) => Fila[])>;
  /** Tabla -> respuesta de error de PostgREST (p. ej. un 42501 sin GRANT), o cual segun la consulta. */
  errores?: Record<string, RespuestaFalsa | ((url: URL) => RespuestaFalsa | undefined)>;
  rpc?: Record<string, (cuerpo: unknown) => RespuestaFalsa>;
  /** Contesta antes que lo demas, si devuelve algo. Si lanza, es una peticion que se corta; si no termina, una colgada. */
  alPedir?: (peticion: Peticion) => RespuestaFalsa | undefined | Promise<RespuestaFalsa | undefined>;
}

export interface Peticion {
  metodo: string;
  recurso: string;
  url: string;
  /** El JSON que mando supabase-js (escrituras y RPC); undefined si no hubo cuerpo. */
  cuerpo?: unknown;
}

const OBJETO = "application/vnd.pgrst.object+json";

function respuesta(status: number, body: unknown, cabeceras: Record<string, string> = {}): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...cabeceras },
  });
}

/** El `rpc` de un cliente hecho a mano, en una base que todavia no tiene ninguna funcion. */
export const sinFunciones = () => ({
  single: async () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function in the schema cache" } }),
});

/** El error que manda PostgREST 12 cuando `.single()` no recibe exactamente una fila. */
export function errorNoEsUnaFila(filas: number) {
  return {
    code: "PGRST116",
    details: `The result contains ${filas} rows`,
    hint: null,
    message: "Cannot coerce the result to a single JSON object",
  };
}

/**
 * De una funcion, PostgREST saca solo las columnas del `select`: ordenar por otra
 * contesta 42703 aunque la funcion la devuelva. En una tabla no pasa.
 */
function ordenSinPedir({ searchParams }: URL): string | undefined {
  const pedidas = (searchParams.get("select") ?? "*").split(",");
  if (pedidas.includes("*")) return undefined;
  return searchParams.get("order")?.split(",").map((parte) => parte.split(".")[0]!).find((columna) => !pedidas.includes(columna));
}

export function crearSupabaseFalso(opciones: OpcionesSupabaseFalso) {
  const peticiones: Peticion[] = [];

  const fetchFalso = async (entrada: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(entrada instanceof Request ? entrada.url : String(entrada));
    const metodo = (init?.method ?? "GET").toUpperCase();
    const cabeceras = new Headers(init?.headers);
    const recurso = url.pathname.replace(/^\/rest\/v1\//, "");
    const cuerpo: unknown = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : undefined;
    const peticion = { metodo, recurso, url: url.toString(), cuerpo };
    peticiones.push(peticion);
    const antes = opciones.alPedir && (await opciones.alPedir(peticion));
    if (antes) return respuesta(antes.status, antes.body);

    if (recurso.startsWith("rpc/")) {
      const manejador = opciones.rpc?.[recurso.slice(4)];
      if (!manejador) return respuesta(404, { code: "PGRST202", message: `rpc ${recurso} sin manejador en la prueba` });
      const falta = ordenSinPedir(url);
      if (falta) return respuesta(400, { code: "42703", details: null, hint: null, message: `column ${recurso.slice(4)}.${falta} does not exist` });
      const r = manejador(cuerpo);
      const desde = Number(url.searchParams.get("offset") ?? 0);
      const cuantas = Number(url.searchParams.get("limit") ?? Number.POSITIVE_INFINITY);
      if (!Array.isArray(r.body)) return respuesta(r.status, r.body);
      const devueltas = r.body.slice(desde, desde + cuantas);
      if (cabeceras.get("Accept") !== OBJETO) return respuesta(r.status, devueltas);
      return devueltas.length === 1 ? respuesta(r.status, devueltas[0]) : respuesta(406, errorNoEsUnaFila(devueltas.length));
    }

    const error = opciones.errores?.[recurso];
    const fallo = typeof error === "function" ? error(url) : error;
    if (fallo) return respuesta(fallo.status, metodo === "HEAD" ? undefined : fallo.body);

    const tabla = opciones.tablas?.[recurso] ?? [];
    const todas = typeof tabla === "function" ? tabla(url) : tabla;
    const limite = Number(url.searchParams.get("limit") ?? Number.NaN);
    const filas = Number.isInteger(limite) ? todas.slice(0, limite) : todas;
    // El total es de todas: `limit` recorta las filas, no el recuento.
    const rango = { "Content-Range": `0-${Math.max(filas.length - 1, 0)}/${todas.length}` };

    if (metodo === "HEAD") return respuesta(200, undefined, rango);
    if (cabeceras.get("Accept") === OBJETO) {
      return filas.length === 1 ? respuesta(200, filas[0], rango) : respuesta(406, errorNoEsUnaFila(filas.length));
    }
    return respuesta(200, filas, rango);
  };

  const cliente = createClient("https://supabase-falso.invalid", "anon-de-prueba", {
    global: { fetch: fetchFalso },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const usuario = opciones.usuario;
  return {
    peticiones,
    cliente: {
      from: cliente.from.bind(cliente),
      rpc: cliente.rpc.bind(cliente),
      auth: {
        getUser: async () =>
          usuario
            ? { data: { user: usuario }, error: null }
            : {
                data: { user: null },
                error: Object.assign(new Error("Auth session missing!"), { name: "AuthSessionMissingError", status: 400 }),
              },
      },
    },
  };
}
