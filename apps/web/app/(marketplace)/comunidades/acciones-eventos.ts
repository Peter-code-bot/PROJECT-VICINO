"use server";

/**
 * Eventos de una comunidad: "Asistire" y la lista que se pide bajo demanda.
 *
 * SOLO se exportan funciones async: en un archivo "use server" cualquier otra
 * exportacion es un endpoint publico, y un export de tipo da 500.
 *
 * Mismo orden que actions.ts: sesion -> freno -> validador -> RPC ->
 * revalidatePath. Devuelve `{ data }` o `{ error }`; los errores de la base
 * pasan por traducirErrorComunidad y solo lo inesperado va a Sentry.
 */

import { headers } from "next/headers";
import * as Sentry from "@sentry/nextjs";
import { asistenciaSchema } from "@vicino/shared";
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
import { leerBooleano, leerNumero } from "@/lib/comunidades/tipos";
import { leerEventosConFoto } from "@/lib/comunidades/eventos/leer-eventos";
import type { EventoConFoto } from "@/lib/comunidades/eventos/vista-evento";

/**
 * Sin lugares (23514), no miembro o cuenta suspendida (42501), evento que no
 * se ve (P0002), cancelado o ya paso (22023): el sistema funcionando, no un
 * incidente.
 */
const CODIGOS_ESPERADOS = new Set([
  CODIGO_CUOTA,
  CODIGO_PERMISO,
  CODIGO_NO_EXISTE,
  CODIGO_ARGUMENTO,
  CODIGO_DUPLICADO,
]);

const TAGS_ASISTENCIA = { action: "alternar_asistencia_evento", area: "comunidades" } as const;
const TAGS_LISTA = { action: "eventos_de_comunidad", area: "comunidades" } as const;

const listaSchema = z.object({ communityId: z.string().uuid(), pasados: z.boolean() });

/**
 * "Asistire" con el estado deseado (no un alternar): un doble toque no
 * desmarca. La base revisa cupo, cancelado, terminado y membresia.
 */
export async function marcarAsistencia(
  eventId: string,
  asistir: boolean,
): Promise<{ data: { asistire: boolean; asistentesCount: number } } | { error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Inicia sesión para continuar." };

  const freno = await enforce(writeRateLimit, `write:${user.id}`);
  if (!freno.ok) return { error: freno.error };

  const parsed = asistenciaSchema.safeParse({ eventId, asistir });
  if (!parsed.success) return { error: "Evento inválido." };

  const { data, error } = await supabase.rpc("alternar_asistencia_evento", {
    p_event_id: parsed.data.eventId,
    p_asistir: parsed.data.asistir,
  });
  if (error) {
    if (!error.code || !CODIGOS_ESPERADOS.has(error.code)) Sentry.captureException(error, { tags: TAGS_ASISTENCIA });
    return { error: traducirErrorComunidad(error) };
  }

  // Solo llega el id del evento, no el de su comunidad: se revalida el patron.
  // Lleva el grupo de rutas porque las etiquetas implicitas salen de la ruta
  // del archivo (next/dist/server/lib/implicit-tags.js), y "layout" alcanza la
  // pagina del evento, la lista y el muro de la comunidad. Revalidar tambien
  // vuelve a pintar la pagina abierta con el conteo nuevo.
  await revalidatePath("/(marketplace)/comunidades/[id]", "layout");
  return {
    data: {
      asistire: leerBooleano(data, "asistire", parsed.data.asistir),
      asistentesCount: leerNumero(data, "asistentes_count", 0),
    },
  };
}

/**
 * Los eventos de una comunidad con sus fotos firmadas. La lista de la
 * comunidad pide asi los pasados, solo cuando alguien los abre.
 */
export async function cargarEventos(
  communityId: string,
  pasados: boolean,
): Promise<{ data: EventoConFoto[] } | { error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Inicia sesión para continuar." };

  const freno = await enforce(readHeavyRateLimit, `read:${getClientIp(await headers())}`);
  if (!freno.ok) return { error: freno.error };

  const parsed = listaSchema.safeParse({ communityId, pasados });
  if (!parsed.success) return { error: "Comunidad inválida." };

  const r = await leerEventosConFoto(supabase, parsed.data.communityId, parsed.data.pasados);
  if ("error" in r) {
    if (!r.error.code || !CODIGOS_ESPERADOS.has(r.error.code)) Sentry.captureException(r.error, { tags: TAGS_LISTA });
    return { error: traducirErrorComunidad(r.error) };
  }
  return { data: r.data };
}
