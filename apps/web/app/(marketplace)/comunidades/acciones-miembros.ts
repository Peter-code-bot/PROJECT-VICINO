"use server";

/**
 * Administrar > Miembros y Numeros: sacar (con veto opcional), quitar el veto
 * y las dos lecturas del mando.
 *
 * SOLO se exportan funciones async: en un archivo "use server" cualquier otra
 * exportacion es un endpoint publico.
 *
 * Mismo orden que actions.ts: sesion -> freno -> validador -> RPC ->
 * revalidatePath. Devuelve `{ data }` o `{ error }`.
 */

import { headers } from "next/headers";
import * as Sentry from "@sentry/nextjs";
import {
  expulsarMiembroSchema,
  vetoSchema,
  type ExpulsarMiembroInput,
  type VetoInput,
} from "@vicino/shared";
import { z } from "zod";
import { revalidatePath } from "@/lib/revalidate-session";
import { createClient } from "@/lib/supabase/server";
import { enforce, getClientIp, readHeavyRateLimit, writeRateLimit } from "@/lib/rate-limit";
import {
  traducirErrorComunidad,
  CODIGO_CUOTA,
  CODIGO_PERMISO,
  CODIGO_NO_EXISTE,
  CODIGO_ARGUMENTO,
  CODIGO_DUPLICADO,
} from "@/lib/comunidades/errores";
import { leerBooleano } from "@/lib/comunidades/tipos";
import type { NumerosDeComunidad, VetadoDeComunidad } from "@/lib/comunidades/tipos";
import { argumentosDeCursor, siguienteCursorPersona, type CursorPersona } from "@/lib/comunidades/cursor-persona";
import { porQueNoHayUsuario } from "@/lib/comunidades/sin-usuario";

/** Sin mando (42501), persona que ya no esta (P0002), a si mismo (22023): el sistema funcionando. */
const CODIGOS_ESPERADOS = new Set([
  CODIGO_CUOTA,
  CODIGO_PERMISO,
  CODIGO_NO_EXISTE,
  CODIGO_ARGUMENTO,
  CODIGO_DUPLICADO,
]);

const TAGS_EXPULSAR = { action: "expulsar_miembro_comunidad", area: "comunidades" } as const;
const TAGS_VETO = { action: "quitar_veto_comunidad", area: "comunidades" } as const;
const TAGS_VETADOS = { action: "vetados_de_comunidad", area: "comunidades" } as const;
const TAGS_NUMEROS = { action: "numeros_de_mi_comunidad", area: "comunidades" } as const;

const uuid = z.string().uuid();

/** Vetados por pagina, como el padron (vetados_de_comunidad acota de 1 a 50). */
const PAGINA_VETADOS = 50;

const vetadosSchema = z.object({
  communityId: uuid,
  // El par de la ultima fila. Se valida pero no se transforma: viaja a la base tal cual llego.
  desde: z.object({ desde: z.iso.datetime({ offset: true }), user_id: uuid }).optional(),
});

type Cliente = Awaited<ReturnType<typeof createClient>>;

async function sesionYFrenoDeEscritura(): Promise<{ ok: true; supabase: Cliente } | { ok: false; error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Inicia sesión para continuar." };
  const freno = await enforce(writeRateLimit, `write:${user.id}`);
  if (!freno.ok) return { ok: false, error: freno.error };
  return { ok: true, supabase };
}

async function sesionYFrenoDeLectura(): Promise<{ ok: true; supabase: Cliente } | { ok: false; error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: porQueNoHayUsuario(authError) };
  const freno = await enforce(readHeavyRateLimit, `read:${getClientIp(await headers())}`);
  if (!freno.ok) return { ok: false, error: freno.error };
  return { ok: true, supabase };
}

function reportar(error: { code?: string }, tags: Record<string, string>): void {
  if (!error.code || !CODIGOS_ESPERADOS.has(error.code)) Sentry.captureException(error, { tags });
}

/** El mando saca a alguien; con `vetar` (por omision si) tampoco podra volver a entrar. */
export async function expulsarMiembro(
  input: ExpulsarMiembroInput,
): Promise<{ data: { vetado: boolean } } | { error: string }> {
  const s = await sesionYFrenoDeEscritura();
  if (!s.ok) return { error: s.error };

  const parsed = expulsarMiembroSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  const { communityId, userId, vetar } = parsed.data;

  const { data, error } = await s.supabase.rpc("expulsar_miembro_comunidad", {
    p_community_id: communityId,
    p_user_id: userId,
    p_vetar: vetar,
  });
  if (error) {
    reportar(error, TAGS_EXPULSAR);
    return { error: traducirErrorComunidad(error) };
  }

  await revalidatePath(`/comunidades/${communityId}`);
  await revalidatePath(`/comunidades/${communityId}/administrar`);
  // Si la forma no es la esperada, lo que se pidio es lo que quedo.
  return { data: { vetado: leerBooleano(data, "vetado", vetar) } };
}

/** El mando quita el veto de una persona. Quitarlo dos veces no falla. */
export async function quitarVeto(input: VetoInput): Promise<{ data: { vetoQuitado: boolean } } | { error: string }> {
  const s = await sesionYFrenoDeEscritura();
  if (!s.ok) return { error: s.error };

  const parsed = vetoSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  const { communityId, userId } = parsed.data;

  const { data, error } = await s.supabase.rpc("quitar_veto_comunidad", {
    p_community_id: communityId,
    p_user_id: userId,
  });
  if (error) {
    reportar(error, TAGS_VETO);
    return { error: traducirErrorComunidad(error) };
  }

  await revalidatePath(`/comunidades/${communityId}`);
  await revalidatePath(`/comunidades/${communityId}/administrar`);
  return { data: { vetoQuitado: leerBooleano(data, "veto_quitado", true) } };
}

/**
 * Los vetados de la comunidad, del mas nuevo al mas viejo, solo para el mando,
 * de 50 en 50. `desde` es el par (vetado_at, user_id) de la ultima fila de la
 * pagina anterior, con el vetado_at TAL CUAL lo dio la base, y el cursor que
 * vuelve tambien (pasarlo por Date perderia los microsegundos). cursor null =
 * no hay mas.
 */
export async function cargarVetados(
  communityId: string,
  desde?: CursorPersona,
): Promise<{ data: { items: VetadoDeComunidad[]; cursor: CursorPersona | null } } | { error: string }> {
  const s = await sesionYFrenoDeLectura();
  if (!s.ok) return { error: s.error };

  const parsed = vetadosSchema.safeParse({ communityId, desde });
  if (!parsed.success) return { error: "Comunidad no disponible." };

  const { data, error } = await s.supabase.rpc("vetados_de_comunidad", {
    p_community_id: parsed.data.communityId,
    p_limite: PAGINA_VETADOS,
    ...argumentosDeCursor(parsed.data.desde),
  });
  if (error) {
    reportar(error, TAGS_VETADOS);
    return { error: traducirErrorComunidad(error) };
  }
  const filas = data ?? [];
  return { data: { items: filas, cursor: siguienteCursorPersona(filas, PAGINA_VETADOS, (f) => f.vetado_at) } };
}

/** Los conteos de la comunidad para el mando (nunca nada por persona). */
export async function cargarNumeros(
  communityId: string,
): Promise<{ data: NumerosDeComunidad } | { error: string }> {
  const s = await sesionYFrenoDeLectura();
  if (!s.ok) return { error: s.error };

  const id = uuid.safeParse(communityId);
  if (!id.success) return { error: "Comunidad no disponible." };

  const { data, error } = await s.supabase.rpc("numeros_de_mi_comunidad", { p_community_id: id.data });
  if (error) {
    reportar(error, TAGS_NUMEROS);
    return { error: traducirErrorComunidad(error) };
  }
  const fila = data?.[0];
  if (!fila) return { error: "No se pudieron leer los números ahora mismo." };
  return { data: fila };
}
