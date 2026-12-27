"use server";

/**
 * Buscar comunidades por su nombre, desde Descubrir.
 *
 * SOLO se exportan funciones async: en un archivo "use server" cualquier otra
 * exportacion es un endpoint publico.
 */

import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { enforce, readHeavyRateLimit } from "@/lib/rate-limit";
import { TOPE_BUSCAR, textoABuscar } from "@/lib/comunidades/buscar";
import { CODIGO_ARGUMENTO, CODIGO_PERMISO, traducirErrorComunidad } from "@/lib/comunidades/errores";
import { withCommunityPhotos } from "@/lib/comunidades/group-photo";
import { porQueNoHayUsuario } from "@/lib/comunidades/sin-usuario";
import type { ComunidadCercana } from "@/lib/comunidades/tipos";

const TAGS = { action: "buscar_comunidades", area: "comunidades" } as const;

const busquedaSchema = z.object({
  // Un tope para no recorrer un texto enorme: las letras las cuenta textoABuscar.
  texto: z.string().max(300),
  lat: z.number().min(-90).max(90).nullable(),
  lng: z.number().min(-180).max(180).nullable(),
});

/** `sinBuscador`: la base todavia no tiene la funcion, y la pantalla se queda como antes. */
export async function buscarComunidades(input: {
  texto: string;
  lat: number | null;
  lng: number | null;
}): Promise<{ data: ComunidadCercana[] } | { sinBuscador: true } | { error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();
  if (!user) return { error: porQueNoHayUsuario(authError) };
  // Por persona y no por red: quienes estan en el mismo lugar salen por la misma, y cada palabra gasta varias.
  const freno = await enforce(readHeavyRateLimit, `com-buscar:${user.id}`);
  if (!freno.ok) return { error: freno.error };

  const parsed = busquedaSchema.safeParse(input);
  const texto = parsed.success ? textoABuscar(parsed.data.texto) : null;
  if (!parsed.success || texto === null) return { error: "Escribe de 3 a 60 letras." };
  const { lat, lng } = parsed.data;

  const { data, error } = await supabase.rpc("buscar_comunidades", {
    p_texto: texto,
    result_limit: TOPE_BUSCAR,
    ...(lat !== null && lng !== null ? { p_lat: lat, p_lng: lng } : {}),
  });
  if (error?.code === "PGRST202") return { sinBuscador: true };
  if (error) {
    if (error.code !== CODIGO_ARGUMENTO && error.code !== CODIGO_PERMISO) Sentry.captureException(error, { tags: TAGS });
    return { error: traducirErrorComunidad(error) };
  }
  return { data: await withCommunityPhotos(supabase, data ?? []) };
}
