"use server";

import { z } from "zod";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@/lib/supabase/server";
import { enforce, writeRateLimit } from "@/lib/rate-limit";
import { revalidatePath } from "@/lib/revalidate-session";
import { avisoDeSuspension } from "@/lib/perfil/cuenta-en-revision";
import { MAX_PRODUCT_MEDIA } from "@/lib/media/product-media-policy";

const NO_SE_GUARDO = "No se pudo guardar el diseño de la galería. Intenta de nuevo.";
const CAMBIO = "Las fotos de esta publicación cambiaron en otra pestaña o teléfono. Recarga la página para acomodarlas como están ahora.";

/** De sobra para lo que hoy se puede elegir: uno guardado hace tiempo no debe impedir acomodar. */
const espacios = z.number().int().min(1).max(12);
const fotos = z.array(z.string().min(1).max(2048)).min(1).max(MAX_PRODUCT_MEDIA);
const pedido = z.object({
  id: z.string().uuid(),
  fotos,
  /** Como estaban al abrir el diseño. */
  antes: fotos,
  tamanos: z.array(z.object({ colSpan: espacios, rowSpan: espacios })).max(MAX_PRODUCT_MEDIA),
});

const igual = (unas: string[], otras: string[]) => JSON.stringify(unas) === JSON.stringify(otras);

/**
 * El orden y el tamaño de las fotos de la ficha. Solo acomoda: tienen que ser las que la publicación ya tiene, y para
 * poner o quitar está el formulario. La primera es la portada.
 */
export async function guardarDisenoDeGaleria(entrada: z.input<typeof pedido>): Promise<{ error?: string }> {
  const leida = pedido.safeParse(entrada);
  if (!leida.success) return { error: NO_SE_GUARDO };
  const { id, fotos: acomodadas, antes, tamanos } = leida.data;

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Tu sesión se cerró. Entra otra vez para guardar el diseño." };

  const rate = await enforce(writeRateLimit, `write:${user.id}`);
  if (!rate.ok) return { error: rate.error };

  const fallo = async (error: { code: string; message: string }, step: string) => {
    Sentry.captureException(error, { tags: { action: "guardarDisenoDeGaleria", step }, contexts: { supabase: { code: error.code } } });
    return { error: (await avisoDeSuspension(supabase, user.id, error)) ?? NO_SE_GUARDO };
  };

  const { data: publicacion, error: errorAlLeer } = await supabase
    .from("products_services")
    .select("galeria_imagenes, updated_at")
    .eq("id", id)
    .eq("creador_id", user.id)
    .neq("estatus", "eliminado")
    .maybeSingle();
  if (errorAlLeer) return fallo(errorAlLeer, "leer");
  if (!publicacion) return { error: "Esa publicación ya no está disponible." };

  const guardadas = publicacion.galeria_imagenes ?? [];
  // Si ya están como se piden, es el segundo toque de un guardado cuya respuesta no llegó.
  if (!igual(guardadas, antes) && !igual(guardadas, acomodadas)) return { error: CAMBIO };
  if (!igual([...guardadas].sort(), [...acomodadas].sort())) return { error: NO_SE_GUARDO };

  // Con la fecha que se acaba de leer: si algo cambia en medio, no se escribe encima.
  const escritura = supabase
    .from("products_services")
    .update({ gallery_sizes: tamanos, galeria_imagenes: acomodadas, imagen_principal: acomodadas[0] ?? null })
    .eq("id", id)
    .eq("creador_id", user.id)
    .neq("estatus", "eliminado");
  const leidaEl = publicacion.updated_at;
  const { data: guardada, error } = await (leidaEl === null ? escritura.is("updated_at", null) : escritura.eq("updated_at", leidaEl))
    .select("id")
    .maybeSingle();
  if (error) return fallo(error, "guardar");
  if (!guardada) return { error: CAMBIO };

  // La copia de la galería (media_assets) lleva el mismo orden. No decide lo que se ve: si falla, el diseño ya quedó.
  const { error: errorDeCopia } = await supabase.rpc("copiar_galeria_de_publicacion", { p_publicacion: id });
  if (errorDeCopia && errorDeCopia.code !== "PGRST202") {
    Sentry.captureException(errorDeCopia, { tags: { action: "guardarDisenoDeGaleria", step: "copiar" }, contexts: { supabase: { code: errorDeCopia.code } } });
  }

  // La portada también sale en el inicio y en las listas de quien vende.
  await revalidatePath("/perfil");
  await revalidatePath("/");
  await revalidatePath("/seller/listings");
  return {};
}
