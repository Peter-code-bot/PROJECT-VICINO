import * as Sentry from "@sentry/nextjs";
import { confirmarDocumentosCuenta } from "@/app/actions/legal";
import { estadoEnLaBaseSchema, versionesPorConfirmar } from "@/lib/auth/confirmacion-legal";
import { enforce, getClientIp, paginaRateLimit } from "@/lib/rate-limit";
import { createClient } from "@/lib/supabase/server";

/**
 * La confirmación para la pantalla que se quedó abierta mientras cambiaba un documento.
 *
 * Va por aquí y no por la acción del servidor: una acción sale con la dirección de la
 * pantalla, y al que le falta confirmar el proxy se la desvía a /confirmar-cuenta. No
 * llegaría, y se perdería lo que esa pantalla tenía escrito.
 *
 * Está en /api/session/ porque el modo sin conexión no guarda nada de ahí (next.config.ts):
 * una respuesta vieja pediría confirmar lo ya confirmado.
 */
const NO_GUARDAR = { "Cache-Control": "private, no-store" };

/** Qué vale hoy y cuáles de esos documentos cambiaron desde lo que confirmó la persona. */
export async function GET(request: Request): Promise<Response> {
  const rate = await enforce(paginaRateLimit, `sesion:${getClientIp(request.headers)}`);
  if (!rate.ok) return Response.json({ error: rate.error }, { status: 429, headers: NO_GUARDAR });
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "Inicia sesión para continuar." }, { status: 401, headers: NO_GUARDAR });
  const { data, error } = await supabase.rpc("estado_confirmacion_legal");
  const estado = estadoEnLaBaseSchema.safeParse(data);
  if (error || !estado.success) {
    Sentry.captureException(error ?? new Error("Estado legal ilegible"), { tags: { api: "session/legal" } });
    return Response.json({ error: "No pudimos comprobar los documentos." }, { status: 503, headers: NO_GUARDAR });
  }
  const { documents } = estado.data;
  // Lo que esta web no sabe enseñar no se pide.
  const sePuedePedir = versionesPorConfirmar(estado.data) !== null;
  return Response.json({
    vigentes: Object.fromEntries(documents.map(({ documento, version }) => [documento, version])),
    cambiaron: sePuedePedir ? documents.filter(({ confirmada }) => !confirmada).map(({ documento }) => documento) : [],
  }, { headers: NO_GUARDAR });
}

export async function POST(request: Request): Promise<Response> {
  if (request.headers.get("origin") !== new URL(request.url).origin) {
    return Response.json({ error: "No pudimos guardar la confirmación." }, { status: 403, headers: NO_GUARDAR });
  }
  const resultado = await confirmarDocumentosCuenta(await request.json().catch(() => null));
  return Response.json(resultado, { status: "error" in resultado ? 409 : 200, headers: NO_GUARDAR });
}
