"use server";

/**
 * Administrar > Pasar la comunidad: quien la administra se la deja a otro
 * miembro.
 *
 * SOLO se exportan funciones async: en un archivo "use server" cualquier otra
 * exportacion es un endpoint publico.
 */

import * as Sentry from "@sentry/nextjs";
import { moderadorComunidadSchema } from "@vicino/shared";
import { revalidatePath } from "@/lib/revalidate-session";
import { createClient } from "@/lib/supabase/server";
import { enforce, writeRateLimit } from "@/lib/rate-limit";
import {
  traducirErrorComunidad,
  CODIGO_ARGUMENTO,
  CODIGO_CUOTA,
  CODIGO_NO_EXISTE,
  CODIGO_PERMISO,
} from "@/lib/comunidades/errores";
import { leerTexto } from "@/lib/comunidades/tipos";

/** Ya no la administra, la otra persona se fue, no puede o eligio mal: el sistema funcionando. */
const CODIGOS_ESPERADOS = new Set([CODIGO_CUOTA, CODIGO_PERMISO, CODIGO_NO_EXISTE, CODIGO_ARGUMENTO]);

const TAGS = { action: "pasar_mando_comunidad", area: "comunidades" } as const;

type Cliente = Awaited<ReturnType<typeof createClient>>;

/** Mi rol en la comunidad, o null si no se pudo leer. "" = la veo y no estoy en ella. */
async function miRol(supabase: Cliente, communityId: string): Promise<string | null> {
  const { data, error } = await supabase.rpc("detalle_comunidad", { p_community_id: communityId });
  const fila = data?.[0];
  return error || !fila ? null : (fila.mi_rol ?? "");
}

/**
 * `mi_rol` es como queda quien la paso; null, que ya la habia pasado: si la
 * primera respuesta se perdio, al repetir la base solo sabe decir que no la
 * administra. `sinFuncion`: la base todavia no sabe pasarla.
 */
export async function pasarComunidad(input: {
  community_id: string;
  user_id: string;
}): Promise<{ data: { mi_rol: "moderator" | "member" | null } } | { sinFuncion: true } | { error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Inicia sesión para continuar." };
  const freno = await enforce(writeRateLimit, `write:${user.id}`);
  if (!freno.ok) return { error: freno.error };

  const parsed = moderadorComunidadSchema.safeParse(input);
  if (!parsed.success) return { error: "Datos inválidos." };
  const { community_id, user_id } = parsed.data;

  const { data, error } = await supabase.rpc("pasar_mando_comunidad", {
    p_community_id: community_id,
    p_user_id: user_id,
  });
  if (error?.code === "PGRST202") return { sinFuncion: true };

  let yaEstaba = false;
  if (error?.code === CODIGO_PERMISO) {
    const rol = await miRol(supabase, community_id);
    yaEstaba = rol !== null && rol !== "owner";
  }
  if (error && !yaEstaba) {
    if (!CODIGOS_ESPERADOS.has(error.code)) Sentry.captureException(error, { tags: TAGS });
    return { error: traducirErrorComunidad(error) };
  }

  await revalidatePath(`/comunidades/${community_id}`);
  await revalidatePath(`/comunidades/${community_id}/administrar`);
  await revalidatePath("/");
  if (yaEstaba) return { data: { mi_rol: null } };
  return { data: { mi_rol: leerTexto(data, "mi_rol") === "moderator" ? "moderator" : "member" } };
}
