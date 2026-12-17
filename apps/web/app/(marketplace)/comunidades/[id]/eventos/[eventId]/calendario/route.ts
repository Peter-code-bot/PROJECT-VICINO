import * as Sentry from "@sentry/nextjs";
import { createClient } from "@/lib/supabase/server";
import { enforce, getClientIp, readHeavyRateLimit } from "@/lib/rate-limit";
import { leerEventoPublico } from "@/lib/comunidades/eventos/leer-evento-publico";
import { respuestaCalendario } from "@/lib/comunidades/eventos/respuesta-calendario";
import { aEventoCalendario, urlPublicaEvento, type DetalleEventoLeido } from "@/lib/comunidades/eventos/vista-evento";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TAGS = { action: "calendario_evento", area: "comunidades" } as const;
const SIN_CACHE = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } as const;

function noDisponible(status: 429 | 503, code: string, retryAfter: string): Response {
  return Response.json({ code }, { status, headers: { ...SIN_CACHE, "Retry-After": retryAfter } });
}

/**
 * El .ics de un evento: con sesion lee `detalle_evento` (respetando miembro,
 * bloqueo y moderacion). Sin sesion solo atiende eventos de comunidades vivas
 * y publicas via `leerEventoPublico`; una comunidad privada o un UUID
 * malformado devuelve 401 sin revelar si el evento existe.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; eventId: string }> },
): Promise<Response> {
  if (!(await enforce(readHeavyRateLimit, `read:${getClientIp(request.headers)}`)).ok) {
    return noDisponible(429, "rate_limited", "60");
  }
  try {
    const { id, eventId } = await params;
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      if (!UUID_RE.test(id) || !UUID_RE.test(eventId)) return respuestaCalendario(null, false, new Date());
      const resultado = await leerEventoPublico(id, eventId);
      if (resultado.estado === "error") {
        Sentry.captureException(resultado.error, { tags: TAGS });
        return noDisponible(503, "temporarily_unavailable", "5");
      }
      if (resultado.estado === "privada") return respuestaCalendario(null, false, new Date());
      if (resultado.estado === "no_encontrado") return respuestaCalendario(null, true, new Date());
      const evento = aEventoCalendario(
        resultado.evento,
        urlPublicaEvento(resultado.evento.community_id, resultado.evento.id),
      );
      return respuestaCalendario(evento, true, new Date());
    }

    if (!UUID_RE.test(id) || !UUID_RE.test(eventId)) return respuestaCalendario(null, true, new Date());

    const { data, error } = await supabase.rpc("detalle_evento", { p_event_id: eventId });
    if (error) {
      Sentry.captureException(error, { tags: TAGS });
      return noDisponible(503, "temporarily_unavailable", "5");
    }
    const fila: DetalleEventoLeido | undefined = data?.[0];
    // El uuid de la ruta puede venir en mayusculas; la base lo da en minusculas.
    const evento =
      fila && fila.community_id.toLowerCase() === id.toLowerCase()
        ? aEventoCalendario(fila, urlPublicaEvento(fila.community_id, fila.id))
        : null;
    return respuestaCalendario(evento, true, new Date());
  } catch {
    // Un Error propio: la excepcion original podria traer la fila del evento.
    Sentry.captureException(new Error("Calendario de evento no disponible"), { tags: TAGS });
    return noDisponible(503, "temporarily_unavailable", "5");
  }
}
