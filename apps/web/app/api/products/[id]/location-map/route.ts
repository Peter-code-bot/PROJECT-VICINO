import { createHash } from "node:crypto";
import { z } from "zod";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@/lib/supabase/server";
import { usuarioOInvitado } from "@/lib/session-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { ENCUADRE_CERCANO, ENCUADRE_ZONA, productMapSnapshot } from "@/lib/geo/product-map-snapshot";
import { leerUbicacionPublica } from "@/lib/geo/ubicacion-publica-servidor";
import { decimalesRejillaAproximada } from "@/lib/geo/ubicacion-publica";
import { enforce, getClientIp, productMapRateLimit } from "@/lib/rate-limit";
import { frenoEnMemoria } from "@/lib/freno-en-memoria";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Suelo que existe SIN Upstash.
 *
 * Cada peticion que pasa el filtro cuesta una consulta con service_role y un
 * snapshot firmado de Apple Maps, que se cobra por llamada. Por eso la ruta
 * aplica dos topes por IP, en este orden: este contador en memoria y despues
 * el limitador compartido `productMapRateLimit` (lib/rate-limit.ts), que es
 * la cuota global. Si el entorno no tiene configuradas las credenciales de
 * Upstash, `enforce()` deja pasar la peticion y el tope que queda es este.
 * Este contador es por instancia del proceso, no global: no sustituye a la
 * cuota compartida.
 *
 * 20 por minuto e IP es holgado para alguien abriendo fichas a mano: una
 * imagen por ficha y por tema; las vistas siguientes son 304 sin Apple.
 */
const suelo = frenoEnMemoria({ tope: 20, ventanaMs: 60_000 });

const privateHeaders = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
function unavailable(status: number, code: string, retryAfter?: string) {
  return Response.json({ code }, { status, headers: {
    ...privateHeaders, ...(retryAfter ? { "Retry-After": retryAfter } : {}),
  } });
}

/**
 * PNG del dato publico autorizado de una publicacion: el punto exacto de un
 * local revisado o la celda aproximada (~1 km, o ~110 m con VICINO_MAPA_RPC=v3),
 * calculado por la base igual que en el mapa (ubicacion_publica_de_publicacion).
 * Si esa funcion no responde, 503: no hay otro camino.
 *
 * La imagen no lleva coordenadas en la URL ni datos de nadie, y se cachea SOLO
 * en el navegador (`private`): una CDN compartida seguiria sirviendo el mapa de
 * una publicacion que su vendedor acaba de ocultar. `no-cache` + ETag hace que
 * cada vista vuelva aqui (RLS, bloqueos, revision) y reciba un 304 sin pedir
 * otra imagen a Apple si nada cambio; mover el pin o pasar de exacta a
 * aproximada invalida la imagen anterior. La clave publica de una aproximada
 * solo cambia cuando cambia la celda visible o su nivel de detalle.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = z.string().uuid().safeParse((await params).id);
  if (!id.success) return unavailable(404, "not_available");
  try {
    const ip = getClientIp(request.headers);
    if (!suelo.permitir(ip)) return unavailable(429, "rate_limited", "60");
    const limit = await enforce(productMapRateLimit, `product-map:${ip}`);
    if (!limit.ok) return unavailable(429, "rate_limited", "60");
    const supabase = await createClient();
    if (!await usuarioOInvitado(supabase)) return unavailable(401, "authentication_required");
    // RLS enforces status, visibility, blocks and creator access.
    const leerVisible = () => supabase.from("products_services")
      .select("id, updated_at").eq("id", id.data).neq("estatus", "eliminado").maybeSingle();
    const { data: visible, error } = await leerVisible();
    if (error) return unavailable(503, "temporarily_unavailable", "5");
    if (!visible) return unavailable(404, "not_available");
    const dark = new URL(request.url).searchParams.get("theme") === "dark";
    const admin = createAdminClient();
    // Privileged read only after authorization.
    const lectura = await leerUbicacionPublica(admin, visible.id, decimalesRejillaAproximada(process.env.VICINO_MAPA_RPC));
    if (lectura.estado === "error") return unavailable(503, "temporarily_unavailable", "5");
    const { ubicacion } = lectura;
    if (!ubicacion.punto) return unavailable(404, "location_missing");

    // Comprueba la misma versión y la visibilidad después de la lectura con
    // service_role. También aplica antes de permitir reutilizar una imagen (304).
    const { data: vigente, error: errorVigencia } = await leerVisible();
    if (errorVigencia) return unavailable(503, "temporarily_unavailable", "5");
    if (!vigente) return unavailable(404, "not_available");
    if (vigente.updated_at !== visible.updated_at) {
      // updated_at pertenece a TODA la fila: otra edición ajena a geo (y una
      // vista, mientras 20261214130000 no esté aplicada) puede avanzar mientras
      // se abre la ficha. Solo toleramos ese cambio
      // si una segunda lectura devuelve exactamente la misma proyección pública
      // (incluida su revisión), seguida de RLS y una versión de fila estable.
      // Una segunda carrera falla cerrado; nunca se reintenta indefinidamente.
      const relectura = await leerUbicacionPublica(admin, visible.id, ubicacion.decimales);
      if (relectura.estado !== "ok") return unavailable(503, "temporarily_unavailable", "5");
      const { data: estable, error: errorEstable } = await leerVisible();
      if (errorEstable) return unavailable(503, "temporarily_unavailable", "5");
      if (!estable) return unavailable(404, "not_available");
      const nueva = relectura.ubicacion;
      if (estable.updated_at !== vigente.updated_at
        || nueva.precision !== ubicacion.precision
        || nueva.revision !== ubicacion.revision
        || nueva.decimales !== ubicacion.decimales
        || nueva.punto?.lat !== ubicacion.punto.lat
        || nueva.punto?.lng !== ubicacion.punto.lng) {
        return unavailable(409, "location_changed", "1");
      }
    }

    // La revision interna de una aproximada puede avanzar dentro de la celda
    // visible de 1 km. Para revalidar se usa solo el centro publico de la celda.
    const version = ubicacion.precision === "exacta"
      ? ubicacion.revision
      : createHash("sha256").update(JSON.stringify([visible.id, ubicacion.punto.lat, ubicacion.punto.lng])).digest("base64url");
    const etag = `"u${version}-${ubicacion.precision}-${ubicacion.decimales}-${dark ? "d" : "l"}"`;
    const cache = { ...privateHeaders, "Cache-Control": "private, no-cache", ETag: etag };
    if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: cache });
    const encuadre = ubicacion.precision === "exacta" || ubicacion.decimales === 3 ? ENCUADRE_CERCANO : ENCUADRE_ZONA;
    const bytes = await productMapSnapshot(ubicacion.punto, dark, encuadre);
    return new Response(bytes, { headers: { ...cache, "Content-Type": "image/png" } });
  } catch {
    // No adjuntar excepciones del proveedor: pueden incluir URL firmada o clave.
    Sentry.captureException(new Error("Product location map unavailable"), {
      tags: { action: "productLocationMap", productId: id.data },
    });
    return unavailable(503, "temporarily_unavailable", "5");
  }
}
