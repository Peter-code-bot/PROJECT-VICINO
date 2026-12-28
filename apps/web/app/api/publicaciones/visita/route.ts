import { isAuthSessionMissingError } from "@supabase/supabase-js";
import { z } from "zod";
import { diaEnCdmx } from "@/lib/actividad/marcar-visto";
import { cubetaPorIp } from "@/lib/cubeta-ip";
import { reportarError } from "@/lib/observability/reportar";
import { esCanal } from "@/lib/publicaciones/enlace-de-canal";
import {
  enforce,
  getClientIp,
  visitaDelDiaRateLimit,
  visitaPublicacionRateLimit,
  visitaRedRateLimit,
} from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

const visitaSchema = z.object({ publicacion: z.string().uuid(), canal: z.string().nullish() });

/** Los que corren la página sin nadie delante. Cubot es una marca de teléfonos. */
const ROBOT = /(?<!cu)bot|crawl|spider|slurp|headless|lighthouse|externalhit|preview/i;

const responder = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });

/**
 * Cuenta que alguien abrió una publicación: una por persona y día, ni de quien la vende ni de robots.
 *
 * Quien llama no espera nada: con lo que no se cuenta y con lo que falla contesta lo mismo. La cuenta, la red y el
 * navegador solo sirven aquí, en resumen y con el día, para no contar dos veces; a la base llegan el id, que no se
 * guarda y sirve para no contar a quien vende, y el canal del enlace, que es uno de la lista.
 */
export async function POST(request: Request): Promise<Response> {
  if (request.headers.get("origin") !== new URL(request.url).origin) return responder(403);
  const visita = visitaSchema.safeParse(await request.json().catch(() => null));
  if (!visita.success) return responder(400);
  const { publicacion, canal } = visita.data;
  const navegador = request.headers.get("user-agent");
  if (!navegador || ROBOT.test(navegador)) return responder(204);

  try {
    const ip = getClientIp(request.headers);
    const hoy = diaEnCdmx(new Date());
    if (!(await enforce(visitaRedRateLimit, cubetaPorIp("visita-red", ip, hoy))).ok) return responder(204);

    const supabase = await createClient();
    const { data: { user }, error: sesion } = await supabase.auth.getUser();
    // Sin saber quién es, podría ser quien vende.
    if (sesion && !isAuthSessionMissingError(sesion)) return responder(204);

    const persona = user?.id ?? `${ip}|${navegador}`;
    if (!(await enforce(visitaDelDiaRateLimit, cubetaPorIp("visita-dia", `${persona}|${publicacion}`, hoy))).ok) return responder(204);
    if (!(await enforce(visitaPublicacionRateLimit, cubetaPorIp("visita-publicacion", `${ip}|${publicacion}`, hoy))).ok) return responder(204);

    const { error } = await createAdminClient().rpc("contar_visita", {
      p_publicacion: publicacion,
      p_visitante: user?.id,
      p_canal: canal ? (esCanal(canal) ? canal : "otro") : undefined,
    });
    if (error) throw error;
  } catch (error) {
    reportarError(error, { tags: { api: "publicaciones/visita" } });
  }
  return responder(204);
}
