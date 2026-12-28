import { NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { mapCoverageRequestSchema, mapCoverageResultSchema, type MapCoverageRequest } from "@vicino/shared";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { usuarioOInvitado } from "@/lib/session-auth";
import { enforce, getClientIp, readHeavyRateLimit } from "@/lib/rate-limit";
import { frenoEnMemoria } from "@/lib/freno-en-memoria";
import { isPublicationMapEnabled } from "@/lib/publication-map-feature";
import { decimalesRejillaAproximada } from "@/lib/geo/ubicacion-publica";
import { conUnidadDePrecio, leerUnidadesDePrecio } from "@/lib/precio/leer-unidades";

export const dynamic = "force-dynamic";
const localQuota = frenoEnMemoria({ tope: 60, ventanaMs: 60_000 });
const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" };
function reply(body: unknown, status: number, extra = {}) {
  return NextResponse.json(body, { status, headers: { ...headers, ...extra } });
}

/**
 * El mapa sobre el punto público autorizado de cada publicación (GEO-PUB-EXACT,
 * migración 20261108210000): las exactas (solo locales revisados, 20261208200000)
 * salen en su punto; las aproximadas, en la rejilla que decide el servidor con
 * `VICINO_MAPA_RPC` (ver decimalesRejillaAproximada): ~1 km sin la variable,
 * ~110 m con `v3`.
 *
 * search_map_publications_v5 (migración 20261207010000) solo la ejecuta
 * service_role, como v3 y v4 desde 20261206234000. Esta ruta la llama con el
 * cliente de servicio DESPUÉS de verificar la sesión, y le pasa en `p_viewer`
 * el id que devolvió getUser: con service_role auth.uid() es NULL, y sin quien
 * mira la base dejaría de aplicar los bloqueos y todos compartirían la clave de
 * cursor de invitado. La rejilla y quien mira los pone ESTA ruta: la petición
 * del cliente es estricta y no admite ninguno de los dos.
 *
 * Si v5 todavía no existe (migración sin aplicar o sin `notify pgrst`; el
 * preview de la rama usa la base de producción), cae a v2 con el cliente del
 * visitante: ~1 km y sin puntos exactos, como antes. Aunque la variable pida
 * v3, la caída es v2: v3 ya no la ejecuta un cliente, y con service_role se
 * perderían los bloqueos.
 */
const RPC_ACTUAL = "search_map_publications_v5";
const RPC_BASE = "search_map_publications_v2";
// PostgREST: la función no está en la caché de esquema (migración sin aplicar o
// sin `notify pgrst`). Cualquier otro error se devuelve tal cual.
const CODIGO_FUNCION_AUSENTE = "PGRST202";
let avisadaCaida = false;

type ClienteVisitante = Awaited<ReturnType<typeof createClient>>;

async function consultarMapa(visitante: ClienteVisitante, quienMira: string, request: MapCoverageRequest) {
  // Se lee por petición, no al cargar el módulo (en Vercel un cambio de
  // variable exige redeploy de todos modos; en local basta reiniciar).
  const rejilla = decimalesRejillaAproximada(process.env.VICINO_MAPA_RPC);
  const actual = await createAdminClient()
    .rpc(RPC_ACTUAL, { p_request: { ...request, rejilla }, p_viewer: quienMira })
    .abortSignal(AbortSignal.timeout(10_000));
  if (!actual.error || actual.error.code !== CODIGO_FUNCION_AUSENTE) return actual;
  if (!avisadaCaida) {
    avisadaCaida = true;
    Sentry.captureMessage(`mapa: ${RPC_ACTUAL} no existe en la base; se usa ${RPC_BASE}`, {
      level: "warning", tags: { surface: "map", rpc: RPC_ACTUAL },
    });
  }
  return visitante.rpc(RPC_BASE, { p_request: request }).abortSignal(AbortSignal.timeout(10_000));
}

/** Read-only POST: the viewer's search center stays out of URLs and caches. */
export async function POST(request: Request) {
  if (!isPublicationMapEnabled()) return reply({ error: "El mapa estará disponible pronto." }, 503);
  const ip = getClientIp(request.headers);
  if (!localQuota.permitir(`map:${ip}`) || !(await enforce(readHeavyRateLimit, `map:${ip}`)).ok) {
    return reply({ error: "Espera un minuto antes de actualizar el mapa." }, 429, { "Retry-After": "60" });
  }
  let input: unknown;
  try {
    // Also cap chunked bodies; Content-Length alone is not a bound.
    const reader = request.body?.getReader();
    if (!reader) return reply({ error: "Consulta inválida." }, 400);
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 8192) { await reader.cancel(); return reply({ error: "Consulta demasiado grande." }, 413); }
      chunks.push(chunk.value);
    }
    const body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
    input = JSON.parse(new TextDecoder().decode(body));
  } catch { return reply({ error: "Consulta inválida." }, 400); }
  const parsed = mapCoverageRequestSchema.safeParse(input);
  if (!parsed.success) return reply({ error: "Revisa el área y los filtros seleccionados." }, 400);
  try {
    const supabase = await createClient();
    // Auth transport failures must not silently turn a blocked viewer into a guest.
    const usuario = await usuarioOInvitado(supabase);
    if (!usuario) return reply({ error: "Inicia sesión para abrir el mapa." }, 401);
    // La consulta con service_role va solo con una sesión verificada.
    const { data, error } = await consultarMapa(supabase, usuario.id, parsed.data);
    if (error) return reply({ error: error.code === "22023" ? "La búsqueda cambió. Vuelve a la primera página." : "No pudimos cargar las publicaciones. Intenta de nuevo." }, error.code === "22023" ? 409 : 503);
    // Zod strips unknown fields at every output level, including private data.
    const result = mapCoverageResultSchema.safeParse(data);
    if (!result.success) return reply({ error: "No pudimos cargar las publicaciones. Intenta de nuevo." }, 503);
    const { listings } = result.data;
    const unidades = await leerUnidadesDePrecio(supabase, listings.map(({ id }) => id));
    return reply({ ...result.data, listings: conUnidadDePrecio(listings, unidades) }, 200);
  } catch { return reply({ error: "No pudimos cargar las publicaciones. Intenta de nuevo." }, 503); }
}
