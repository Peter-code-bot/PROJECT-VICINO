import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";

type Cliente = Pick<SupabaseClient<Database>, "rpc">;

/** Lo que alguien escribió o eligió, como viene en la dirección de la página. */
interface Escrito {
  q?: string;
  tipo?: string;
  price_min?: string;
  price_max?: string;
}

interface Busqueda {
  /** El slug de una categoría. */
  categoria?: string;
  /** Solo de estas cuentas: las de una universidad. Vacía no enseña ninguna; sin ella, las de todos. */
  soloDe?: string[];
  zona: { lat: number; lng: number; radio: number } | null;
  orden: string;
  desde: number;
  cuantas: number;
}

export interface PaginaDeResultados {
  /** Cuántas cumplen con todo, no solo las de esta página. */
  total: number;
  /** Las de esta página, en su orden. */
  ids: string[];
}

/** El entero más grande que admite la base: una página así de lejos no tiene nada. */
const MAXIMO = 2_147_483_647;

/** Un precio que no es un número no filtra. */
function precio(escrito: string | undefined): number | undefined {
  const numero = Number(escrito);
  return escrito && Number.isFinite(numero) ? numero : undefined;
}

/**
 * Una página de resultados: la base filtra, ordena y cuenta (buscar_publicaciones, 20261229000100), y contesta solo con
 * los ids. Los datos de cada publicación se leen después, con los permisos de quien busca.
 *
 * null: la base todavía no tiene la función.
 */
export async function buscarPublicaciones(
  supabase: Cliente,
  { q, tipo, price_min, price_max }: Escrito,
  { categoria, soloDe, zona, orden, desde, cuantas }: Busqueda,
): Promise<PaginaDeResultados | null> {
  const { data, error } = await supabase
    .rpc("buscar_publicaciones", {
      p_texto: q?.normalize("NFC") || undefined,
      p_categoria: categoria || undefined,
      p_tipo: tipo === "producto" || tipo === "servicio" ? tipo : undefined,
      p_precio_min: precio(price_min),
      p_precio_max: precio(price_max),
      p_solo_de: soloDe,
      p_lat: zona?.lat,
      p_lng: zona?.lng,
      p_radio: zona?.radio,
      p_orden: orden,
      p_desde: Math.min(desde, MAXIMO),
      p_cuantas: cuantas,
    })
    .single();
  if (error?.code === "PGRST202") return null;
  if (error) throw error;
  return data;
}
