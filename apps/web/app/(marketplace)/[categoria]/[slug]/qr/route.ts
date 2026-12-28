import * as Sentry from "@sentry/nextjs";
import { frenoEnMemoria } from "@/lib/freno-en-memoria";
import { esCategoriaDeFicha } from "@/lib/navigation/ruta-de-ficha";
import { respuestaQrDeCanal } from "@/lib/publicaciones/qr-de-canal";
import { enforce, getClientIp, readHeavyRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Cada QR es trabajo de CPU: los mismos dos frenos que el de una invitacion, en su propia cubeta.
const suelo = frenoEnMemoria({ tope: 30, ventanaMs: 60_000 });

function noDisponible(status: number, code: string, retryAfter: string): Response {
  return Response.json({ code }, {
    status,
    headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Retry-After": retryAfter },
  });
}

export async function GET(request: Request): Promise<Response> {
  const clave = `qr-publicacion:${getClientIp(request.headers)}`;
  if (!suelo.permitir(clave) || !(await enforce(readHeavyRateLimit, clave)).ok) {
    return noDisponible(429, "rate_limited", "60");
  }
  try {
    const { pathname, searchParams } = new URL(request.url);
    // Se abre sin sesion: solo dibuja direcciones que pueden ser de una publicacion.
    const canal = esCategoriaDeFicha(pathname.split("/")[1] ?? "") ? searchParams.get("canal") : null;
    return await respuestaQrDeCanal(pathname.replace(/\/qr$/, ""), canal);
  } catch (error) {
    Sentry.captureException(error, { tags: { action: "qr_publicacion" } });
    return noDisponible(503, "temporarily_unavailable", "5");
  }
}
