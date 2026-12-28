import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";

/** De que lado de la venta estaba la persona cuando la calificaron. */
export type LadoDeResena = "buyer_to_seller" | "seller_to_buyer";

/** La ultima reseña cargada. La siguiente pagina empieza justo despues. */
export interface CursorDeResena { created_at: string; id: string }

export const RESENAS_POR_PAGINA = 10;

const COLUMNAS =
  "id, rating, comentario, fotos, respuesta, created_at, review_type, reviewer_id, profiles!reviewer_id(nombre, foto, es_vendedor, seller_type, nombre_negocio), products_services!product_id(id, titulo, categoria, slug, imagen_principal, product_categories(is_primary, categories(slug)))";

/**
 * Una pagina de las reseñas que recibio `persona`, de la mas nueva a la mas vieja.
 * Se pagina por fecha e id, y no por numero de pagina: si llega una reseña nueva
 * mientras alguien lee, ninguna se repite ni se salta. Lanza si la lectura falla.
 */
export async function leerResenas(
  supabase: SupabaseClient<Database>,
  { persona, lado, cursor = null, limite = RESENAS_POR_PAGINA }: {
    persona: string; lado: LadoDeResena; cursor?: CursorDeResena | null; limite?: number;
  },
) {
  let consulta = supabase
    .from("reviews")
    // El total solo hace falta la primera vez.
    .select(COLUMNAS, cursor ? undefined : { count: "exact" })
    .eq("reviewed_id", persona)
    .eq("review_type", lado)
    .eq("visible", true)
    // LEFT JOIN deliberada: queremos preservar la reseña aunque el producto esté
    // eliminado. <ReviewProductLink> degrada a "Producto no disponible" si el
    // join devuelve null. NO cambiar a !inner — esconde reseñas históricas válidas.
    .eq("products_services.estatus", "disponible")
    .eq("products_services.is_hidden", false);
  if (cursor) {
    // La fecha va entre comillas porque lleva `:` y `+`.
    consulta = consulta.or(`created_at.lt."${cursor.created_at}",and(created_at.eq."${cursor.created_at}",id.lt.${cursor.id})`);
  }
  const { data, count } = await consulta
    .order("created_at", { ascending: false, nullsFirst: false })
    .order("id", { ascending: false })
    // Una de mas, que no se enseña: dice si queda otra pagina.
    .limit(limite + 1)
    .throwOnError();
  const resenas = (data ?? []).slice(0, limite);
  const ultima = resenas.at(-1);
  const siguiente: CursorDeResena | null =
    (data ?? []).length > limite && ultima?.created_at ? { created_at: ultima.created_at, id: ultima.id } : null;
  return { resenas, siguiente, total: count ?? resenas.length };
}

/** Lo que el perfil necesita para ofrecer «Ver más» y decir cuantas reseñas hay. */
export interface MasResenas {
  persona: string;
  comoVendedor: CursorDeResena | null;
  comoComprador: CursorDeResena | null;
  total: number;
}

/** La primera pagina de cada lado, para el perfil propio y para la tienda. */
export async function leerResenasDelPerfil(supabase: SupabaseClient<Database>, persona: string) {
  const [vendedor, comprador] = await Promise.all([
    leerResenas(supabase, { persona, lado: "buyer_to_seller" }),
    leerResenas(supabase, { persona, lado: "seller_to_buyer" }),
  ]);
  const masResenas: MasResenas = {
    persona,
    comoVendedor: vendedor.siguiente,
    comoComprador: comprador.siguiente,
    total: vendedor.total + comprador.total,
  };
  return { reviewsAsSeller: vendedor.resenas, reviewsAsBuyer: comprador.resenas, masResenas };
}
