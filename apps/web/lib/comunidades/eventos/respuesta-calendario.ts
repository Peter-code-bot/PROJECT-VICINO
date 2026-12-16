import { crearIcs, type EventoCalendario } from "./calendario";

/**
 * Respuesta de /comunidades/[id]/eventos/[eventId]/calendario, sin tocar la
 * base: la ruta lee la sesion y detalle_evento y pasa aqui lo que encontro.
 *
 * La sesion se comprueba antes que el evento: sin ella la respuesta es 401
 * exista o no el evento, para no contar a nadie que existe. Ninguna respuesta
 * se guarda en caches compartidas: el .ics solo se sirve con sesion y habla
 * de una comunidad que puede ser privada.
 */
const SIN_CACHE = "private, no-store";

function sinCalendario(status: 401 | 404, code: string): Response {
  return Response.json(
    { code },
    { status, headers: { "Cache-Control": SIN_CACHE, "X-Content-Type-Options": "nosniff" } },
  );
}

export function respuestaCalendario(evento: EventoCalendario | null, haySesion: boolean, ahora: Date): Response {
  if (!haySesion) return sinCalendario(401, "unauthorized");
  if (!evento) return sinCalendario(404, "not_found");
  return new Response(crearIcs(evento, ahora), {
    status: 200,
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'attachment; filename="evento-vicino.ics"',
      "Cache-Control": SIN_CACHE,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
