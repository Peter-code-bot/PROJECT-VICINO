"use server";

/**
 * Directorio de comercios de una comunidad (20261216120000): la pagina
 * siguiente ("Ver mas") y el interruptor "Aparecer en el directorio".
 *
 * SOLO se exportan funciones async: en un archivo "use server" cualquier otra
 * exportacion es un endpoint publico, y un export de tipo da 500.
 *
 * Mismo orden que acciones-eventos.ts: sesion -> freno -> validador -> RPC.
 * Devuelve `{ data }` o `{ error }`; los errores de la base pasan por
 * traducirErrorComunidad y solo lo inesperado va a Sentry.
 */

import { headers } from "next/headers";
import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { revalidatePath } from "@/lib/revalidate-session";
import { createClient } from "@/lib/supabase/server";
import { enforce, getClientIp, readHeavyRateLimit, writeRateLimit } from "@/lib/rate-limit";
import {
  traducirErrorComunidad,
  CODIGO_ARGUMENTO,
  CODIGO_NO_EXISTE,
  CODIGO_PERMISO,
} from "@/lib/comunidades/errores";
import { leerBooleano } from "@/lib/comunidades/tipos";
import type { ComercioDelDirectorio, CursorDirectorio } from "@/lib/comunidades/directorio";
import { leerPaginaDirectorio } from "@/lib/comunidades/leer-directorio";

/** No miembro (42501), comunidad caida (P0002), sin modo vendedor o datos (22023): esperados. */
const CODIGOS_ESPERADOS = new Set([CODIGO_PERMISO, CODIGO_NO_EXISTE, CODIGO_ARGUMENTO]);

const TAGS_LISTA = { action: "comercios_de_comunidad", area: "comunidades" } as const;
const TAGS_APARECER = { action: "aparecer_en_directorio_comunidad", area: "comunidades" } as const;

const paginaSchema = z.object({
  communityId: z.string().uuid(),
  despues: z.object({ nombreOrden: z.string().max(400), userId: z.string().uuid() }),
});
const aparecerSchema = z.object({ communityId: z.string().uuid(), aparecer: z.boolean() });

/** La pagina que sigue al cursor: comercios con su vista previa de productos. */
export async function cargarMasComercios(
  communityId: string,
  despues: CursorDirectorio,
): Promise<{ data: { comercios: ComercioDelDirectorio[]; cursor: CursorDirectorio | null } } | { error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Inicia sesión para continuar." };

  const freno = await enforce(readHeavyRateLimit, `read:${getClientIp(await headers())}`);
  if (!freno.ok) return { error: freno.error };

  const parsed = paginaSchema.safeParse({ communityId, despues });
  if (!parsed.success) return { error: "Comunidad inválida." };

  const r = await leerPaginaDirectorio(supabase, parsed.data.communityId, parsed.data.despues);
  if ("error" in r) {
    if (!r.error.code || !CODIGOS_ESPERADOS.has(r.error.code)) Sentry.captureException(r.error, { tags: TAGS_LISTA });
    return { error: traducirErrorComunidad(r.error) };
  }
  return { data: r.data };
}

/**
 * Enciende o apaga MI aparicion en el directorio (estado deseado, no un
 * alternar: un doble toque no la apaga). La base revisa membresia, modo
 * vendedor y cuenta suspendida; apagar siempre se puede.
 */
export async function aparecerEnDirectorio(
  communityId: string,
  aparecer: boolean,
): Promise<{ data: { aparezco: boolean } } | { error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Inicia sesión para continuar." };

  const freno = await enforce(writeRateLimit, `write:${user.id}`);
  if (!freno.ok) return { error: freno.error };

  const parsed = aparecerSchema.safeParse({ communityId, aparecer });
  if (!parsed.success) return { error: "Comunidad inválida." };

  const { data, error } = await supabase.rpc("aparecer_en_directorio_comunidad", {
    p_community_id: parsed.data.communityId,
    p_aparecer: parsed.data.aparecer,
  });
  if (error) {
    if (!error.code || !CODIGOS_ESPERADOS.has(error.code)) Sentry.captureException(error, { tags: TAGS_APARECER });
    return { error: traducirErrorComunidad(error) };
  }

  await revalidatePath(`/comunidades/${parsed.data.communityId}/comercios`);
  return { data: { aparezco: leerBooleano(data, "aparezco", parsed.data.aparecer) } };
}
