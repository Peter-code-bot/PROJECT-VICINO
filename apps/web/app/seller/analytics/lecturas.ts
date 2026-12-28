import { CANALES_ENLACE_NEGOCIO, type CanalEnlaceNegocio } from "@vicino/shared";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { CANALES } from "@/lib/publicaciones/enlace-de-canal";
import type { Database } from "@/types/database.types";

/** PostgREST corta cada respuesta en mil filas. */
const TRAMO = 1000;

const leerTramo = (supabase: SupabaseClient<Database>, vendedor: string, desde: string, primera: number) =>
  supabase
    .from("sale_confirmations")
    .select("completed_at, product_id, products_services(titulo)")
    .eq("seller_id", vendedor)
    .eq("status", "completed")
    .gte("completed_at", desde)
    .order("completed_at", { ascending: true })
    // Dos del mismo instante no cambian de tramo entre una lectura y otra.
    .order("id", { ascending: true })
    .range(primera, primera + TRAMO - 1);

type Venta = NonNullable<Awaited<ReturnType<typeof leerTramo>>["data"]>[number];

/** Todas las ventas cerradas desde esa fecha. Si falla un tramo no salen las de los otros: serian cifras a medias. */
export async function ventasDesde(
  supabase: SupabaseClient<Database>, vendedor: string, desde: string,
): Promise<{ data: Venta[] | null; error: PostgrestError | null }> {
  const ventas: Venta[] = [];
  for (;;) {
    const { data, error } = await leerTramo(supabase, vendedor, desde, ventas.length);
    if (error) return { data: null, error };
    ventas.push(...data);
    if (data.length < TRAMO) return { data: ventas, error: null };
  }
}

const porCanal = z.partialRecord(z.enum(CANALES.map(({ id }) => id)), z.number().int().positive());
const visitasSchema = z.object({
  canales: porCanal,
  publicaciones: z.array(z.object({ id: z.string(), titulo: z.string(), canales: porCanal })),
});
export type VisitasPorCanal = z.infer<typeof visitasSchema>;

/** Las visitas que llegaron por los enlaces de «Enlace y QR» desde ese dia, ya sumadas por la base: todas y las cinco publicaciones con mas. */
export async function visitasPorCanalDesde(
  supabase: SupabaseClient<Database>, dia: string,
): Promise<{ data: VisitasPorCanal | null; error: Error | null }> {
  const { data, error } = await supabase.rpc("mis_visitas_por_canal", { p_desde: dia });
  if (error) return { data: null, error };
  const visitas = visitasSchema.safeParse(data);
  return visitas.success ? { data: visitas.data, error: null } : { data: null, error: new Error("Visitas por canal ilegibles") };
}

/**
 * Cuantos clics recibio cada canal desde esa fecha. Los cuenta la base, y la RLS deja ver solo los propios.
 *
 * Con `limit(1)` y no `head`: sin cuerpo, un fallo llega sin decir cual fue.
 */
export async function clicsDesde(
  supabase: SupabaseClient<Database>, vendedor: string, desde: string,
): Promise<{ data: Map<CanalEnlaceNegocio, number>; error: PostgrestError | null }> {
  const cuentas = await Promise.all(CANALES_ENLACE_NEGOCIO.map(async (canal) => {
    const { count, error } = await supabase
      .from("clics_enlaces_negocio")
      .select("id", { count: "exact" })
      .eq("vendedor_id", vendedor)
      .eq("canal", canal)
      .gte("created_at", desde)
      .limit(1);
    return { canal, error, clics: count ?? 0 };
  }));
  return {
    data: new Map(cuentas.map(({ canal, clics }) => [canal, clics])),
    error: cuentas.find(({ error }) => error)?.error ?? null,
  };
}
