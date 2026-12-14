import * as Sentry from "@sentry/nextjs";
import {
  createClient,
  isAuthApiError,
  isAuthSessionMissingError,
  type SupabaseClient,
} from "@supabase/supabase-js";
import { fetchConLimite } from "@/lib/supabase/fetch-con-limite";
import type { Database } from "@/types/database.types";

/**
 * La identidad de quien llama a /api/chat/como: el token de acceso de una
 * cuenta dormida, que viaja solo en `Authorization`. Nunca se lee la cookie,
 * que es de la cuenta activa.
 */

/** "Bearer " y un JWT: tres partes base64url, ninguna vacia. */
const BEARER = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function tokenBearer(headers: Headers): string | null {
  const valor = headers.get("authorization");
  if (valor === null) return null;
  return BEARER.exec(valor)?.[1] ?? null;
}

export type IdentidadBearer =
  | { ok: true; userId: string; supabase: SupabaseClient<Database> }
  | { ok: false; status: 401 | 503 };

/**
 * Un cliente por peticion, sin sesion guardada: el token va en Authorization
 * de cada peticion a PostgREST, asi que la RLS ve a la cuenta del token y nunca
 * a la anon key sola. Lleva el mismo fetch con tope de lectura que el cliente
 * de la cookie (lib/supabase/server.ts).
 */
function clienteSinEstado(token: string): SupabaseClient<Database> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  return createClient<Database>(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    global: { headers: { Authorization: `Bearer ${token}` }, fetch: fetchConLimite(fetch, url) },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/**
 * La credencial ya no sirve, como la clasifica auth-js 2.99.3 en signOut
 * (GoTrueClient.js:1764-1766): 401, 403 o 404 de GoTrue, o la sesion que ya no
 * existe (session_not_found llega como AuthSessionMissingError con status 400).
 * Lo demas es Auth caido: red, 5xx, 429, cualquier otro 4xx.
 */
function credencialRechazada(error: unknown): boolean {
  if (isAuthSessionMissingError(error)) return true;
  return isAuthApiError(error) && (error.status === 401 || error.status === 403 || error.status === 404);
}

/**
 * La clase del error para la etiqueta: su `name`, que es estable (TypeError,
 * AuthError...) y no el nombre de su constructor, que el build del servidor
 * puede minificar en las clases propias. Un Error que no fija su `name` dice
 * «Error»; un objeto que no es Error, «Object»; para lo demas, su tipo. Nunca
 * su contenido.
 */
function claseDelError(error: unknown): string {
  if (error instanceof Error) return typeof error.name === "string" && error.name !== "" ? error.name : "Error";
  if (typeof error === "object" && error !== null) return "Object";
  return typeof error;
}

/**
 * Verifica el token con GoTrue (getUser(token)) y devuelve su cuenta con el
 * cliente que ya lo lleva. Credencial rechazada → 401; red o Auth caido → 503.
 * Si crear el cliente lanza (configuracion rota), lanza: es un fallo del
 * servicio, no de Auth, y quien llama lo reporta.
 */
export async function identidadBearer(
  token: string,
  crearCliente: (token: string) => SupabaseClient<Database> = clienteSinEstado,
): Promise<IdentidadBearer> {
  const supabase = crearCliente(token);
  try {
    const { data, error } = await supabase.auth.getUser(token);
    if (error) return { ok: false, status: credencialRechazada(error) ? 401 : 503 };
    const userId: unknown = data.user?.id;
    if (typeof userId !== "string" || !UUID.test(userId)) return { ok: false, status: 503 };
    return { ok: true, userId, supabase };
  } catch (error) {
    // auth-js lanza lo que no es un AuthError (una respuesta sin cuenta, por ejemplo).
    // Solo etiquetas: la ruta y la clase del error. Sin extra, sin token ni id de cuenta.
    try {
      Sentry.captureException(error, { tags: { ruta: "chat-como", clase: claseDelError(error) } });
    } catch {
      // Reportar nunca cambia el 503: un SDK que lanza se calla.
    }
    return { ok: false, status: 503 };
  }
}
