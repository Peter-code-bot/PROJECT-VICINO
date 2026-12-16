import * as Sentry from "@sentry/nextjs";
import { respuestaQrInvitacion } from "@/lib/comunidades/qr-invitacion";
import { enforce, getClientIp, readHeavyRateLimit } from "@/lib/rate-limit";
import { frenoEnMemoria } from "@/lib/freno-en-memoria";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Suelo que existe SIN Upstash, como el del minimapa de la ficha: sin las
 * credenciales, readHeavyRateLimit deja pasar todo, y cada QR es trabajo de
 * CPU (codificar y comprimir un PNG de 720 px). Por instancia del proceso, no
 * global. 30 por minuto e IP sobra para quien abre su QR o lo descarga unas
 * cuantas veces, y el navegador lo guarda un dia.
 *
 * Las cubetas de frenoEnMemoria son compartidas por todo el proceso: el
 * prefijo evita contar estas peticiones en el cubo de otra ruta con la misma IP.
 */
const suelo = frenoEnMemoria({ tope: 30, ventanaMs: 60_000 });

const SIN_CACHE = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } as const;

function noDisponible(status: number, code: string, retryAfter: string): Response {
  return Response.json({ code }, { status, headers: { ...SIN_CACHE, "Retry-After": retryAfter } });
}

/**
 * PNG del QR de un enlace de invitacion. No consulta la base (ni si el enlace
 * existe): respuestaQrInvitacion valida la forma del token y dibuja la URL.
 */
export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const clave = `qr-invitacion:${getClientIp(request.headers)}`;
  if (!suelo.permitir(clave) || !(await enforce(readHeavyRateLimit, clave)).ok) {
    return noDisponible(429, "rate_limited", "60");
  }
  try {
    return await respuestaQrInvitacion((await params).token);
  } catch {
    // Un Error propio y sin contexto: la excepcion original o un extra con la
    // peticion podrian llevar el token. La URL que adjunta el SDK la sanea
    // lib/observability (/comunidades/unirse/[token]/qr).
    Sentry.captureException(new Error("QR de invitacion no disponible"), {
      tags: { action: "qr_invitacion", area: "comunidades" },
    });
    return noDisponible(503, "temporarily_unavailable", "5");
  }
}
