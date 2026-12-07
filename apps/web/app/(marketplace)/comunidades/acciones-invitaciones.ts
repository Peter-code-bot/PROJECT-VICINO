"use server";

/**
 * Canje de un enlace de invitacion a una comunidad (/comunidades/unirse/[token]).
 *
 * SOLO se exportan funciones async: en un archivo "use server" cualquier otra
 * exportacion es un endpoint publico, y un export de tipo da 500.
 *
 * Mismo orden que actions.ts: sesion -> freno -> validador de @vicino/shared
 * -> RPC -> revalidatePath. Devuelve `{ data }` o `{ error }`, la forma que
 * useOptimisticMutation ya entiende.
 *
 * El token no va a ningun registro: ni console, ni tags, ni extra. El error
 * que se reporta es el de la base, que no lo lleva (PostgREST manda el
 * argumento en el cuerpo y canjear_invitacion_comunidad no lo repite en
 * ningun mensaje), y el cuerpo que adjunta la integracion de Supabase lo
 * redacta saneo-supabase.ts.
 */

import * as Sentry from "@sentry/nextjs";
import { tokenInvitacionSchema } from "@vicino/shared";
import { revalidatePath } from "@/lib/revalidate-session";
import { createClient } from "@/lib/supabase/server";
import { enforce, writeRateLimit } from "@/lib/rate-limit";
import {
  traducirErrorComunidad,
  CODIGO_CUOTA,
  CODIGO_PERMISO,
  CODIGO_NO_EXISTE,
  CODIGO_ARGUMENTO,
  CODIGO_DUPLICADO,
} from "@/lib/comunidades/errores";
import { leerTexto, type ResultadoCanje } from "@/lib/comunidades/tipos";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const RESULTADOS: ReadonlySet<string> = new Set<ResultadoCanje>([
  "miembro",
  "solicitud",
  "ya_eras_miembro",
  "ya_habias_solicitado",
]);

/**
 * Un enlace caducado, revocado o agotado (P0002), un veto (42501) o una cuota
 * de membresias (23514) son el sistema funcionando: no van a Sentry.
 */
const CODIGOS_ESPERADOS = new Set([
  CODIGO_CUOTA,
  CODIGO_PERMISO,
  CODIGO_NO_EXISTE,
  CODIGO_ARGUMENTO,
  CODIGO_DUPLICADO,
]);

const TAGS = { action: "canjear_invitacion_comunidad", area: "comunidades" } as const;

function esResultadoCanje(valor: string | null): valor is ResultadoCanje {
  return valor !== null && RESULTADOS.has(valor);
}

export async function canjearInvitacion(
  token: string,
): Promise<{ data: { communityId: string; resultado: ResultadoCanje } } | { error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Inicia sesión para continuar." };

  const freno = await enforce(writeRateLimit, `write:${user.id}`);
  if (!freno.ok) return { error: freno.error };

  const parsed = tokenInvitacionSchema.safeParse(token);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Enlace inválido" };

  const { data, error } = await supabase.rpc("canjear_invitacion_comunidad", { p_token: parsed.data });
  if (error) {
    if (!error.code || !CODIGOS_ESPERADOS.has(error.code)) Sentry.captureException(error, { tags: TAGS });
    return { error: traducirErrorComunidad(error) };
  }

  const communityId = leerTexto(data, "community_id");
  const resultado = leerTexto(data, "resultado");
  if (!communityId || !UUID_RE.test(communityId) || !esResultadoCanje(resultado)) {
    Sentry.captureException(new Error("canjear_invitacion_comunidad devolvio una forma inesperada"), {
      tags: TAGS,
    });
    return { error: "No se pudo completar. Intenta de nuevo." };
  }

  // Lo mismo que alternarMembresia: la pagina de la comunidad y el inicio, donde
  // viven el feed y "Mis comunidades".
  await revalidatePath(`/comunidades/${communityId}`);
  await revalidatePath("/");
  return { data: { communityId, resultado } };
}
