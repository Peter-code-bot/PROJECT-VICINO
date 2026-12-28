"use server";

import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { enforce, writeRateLimit } from "@/lib/rate-limit";
import { COMMUNITY_BUCKET, esRutaDeAutor, MAX_IMAGENES_POR_PUBLICACION } from "@/lib/comunidades/media";

const rutasSchema = z.array(z.string()).min(1).max(MAX_IMAGENES_POR_PUBLICACION);
const uuid = z.string().uuid();

/** Con mas eventos que estos no se revisa si hay reportes: no se quita nada. */
const EVENTOS_QUE_SE_REVISAN = 100;

/**
 * Quita del almacen fotos que se subieron y no se usaron. La sesion no puede
 * quitar archivos (20261223230000), asi que lo hace el servidor, solo con las de
 * la carpeta de quien pregunta y que no lleve ninguna publicacion ni evento, a la
 * vista o no.
 *
 * Si se reporto un evento de esa comunidad no se quita ninguna: la foto que ese
 * evento llevaba puede ser lo que hay que revisar, y quien modera tambien pone la
 * suya en eventos de otra persona.
 *
 * No contesta que encontro ni si las quito. Lo que falla va a Sentry sin las rutas.
 */
export async function descartarFotos(rutas: string[]): Promise<void> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return;

  const pedidas = rutasSchema.safeParse(rutas);
  if (!pedidas.success) return;
  const comunidad = uuid.safeParse(pedidas.data[0]?.split("/")[0]);
  if (!comunidad.success || !pedidas.data.every((ruta) => esRutaDeAutor(ruta, comunidad.data, user.id))) return;
  if (!(await enforce(writeRateLimit, `descartar-fotos:${user.id}`)).ok) return;

  try {
    const admin = createAdminClient();
    const enUso = await fotosEnUso(admin, comunidad.data, pedidas.data);
    const libres = pedidas.data.filter((ruta) => !enUso.has(ruta));
    if (libres.length === 0) return;
    const { data, error } = await admin.storage.from(COMMUNITY_BUCKET).remove(libres);
    if (error) throw error;
    if (data.length < libres.length) throw new Error(`El almacen quito ${data.length} de ${libres.length} fotos`);
  } catch (error) {
    Sentry.captureException(error, { tags: { action: "descartar_fotos_de_comunidad", area: "comunidades" } });
  }
}

/** Las que hay que dejar. Lanza si algo no se pudo leer. */
async function fotosEnUso(
  admin: ReturnType<typeof createAdminClient>,
  communityId: string,
  rutas: string[],
): Promise<Set<string>> {
  const [publicaciones, eventos, deLaComunidad] = await Promise.all([
    admin.from("community_posts").select("imagenes").eq("community_id", communityId).overlaps("imagenes", rutas),
    admin.from("community_events").select("foto_path").in("foto_path", rutas),
    admin
      .from("community_events")
      .select("id")
      .eq("community_id", communityId)
      .limit(EVENTOS_QUE_SE_REVISAN + 1),
  ]);
  const fallo = publicaciones.error ?? eventos.error ?? deLaComunidad.error;
  if (fallo) throw fallo;

  const ids = (deLaComunidad.data ?? []).map(({ id }) => id);
  if (ids.length > EVENTOS_QUE_SE_REVISAN) return new Set(rutas);
  if (ids.length > 0) {
    const reportes = await admin.from("reports").select("target_id").eq("target_type", "community_event").in("target_id", ids).limit(1);
    if (reportes.error) throw reportes.error;
    if (reportes.data.length > 0) return new Set(rutas);
  }
  return new Set([
    ...(publicaciones.data ?? []).flatMap(({ imagenes }) => imagenes),
    ...(eventos.data ?? []).flatMap(({ foto_path }) => foto_path ?? []),
  ]);
}
