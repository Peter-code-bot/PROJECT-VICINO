import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import {
  COLUMNAS_ORDEN_VISTA,
  COLUMNAS_RECLAMO_VISTA,
  ordenPagoVistaSchema,
  reclamoVistaSchema,
  type OrdenPagoVista,
  type ReclamoVista,
} from "./tipos";

export interface OrdenConReclamo {
  orden: OrdenPagoVista;
  /** El abierto si lo hay; si no, el mas reciente. */
  reclamo: ReclamoVista | null;
}

/** Las ordenes de unas ventas, o las mas nuevas de un chat. */
export type CualesOrdenes = { ventas: readonly string[] } | { chat: string };

/** De sobra para un chat: que ninguna orden que aun se pueda reclamar quede fuera. */
const MAX_DEL_CHAT = 20;

/** Ordenes con su reclamo. `null` si algo no se pudo leer: quien llama conserva lo que ya tenia. */
export async function leerOrdenes(supabase: SupabaseClient<Database>, cuales: CualesOrdenes): Promise<OrdenConReclamo[] | null> {
  const consulta = supabase.from("ordenes_pago").select(COLUMNAS_ORDEN_VISTA);
  const { data: filasOrdenes, error: errorOrdenes } = await ("chat" in cuales
    ? consulta.eq("chat_id", cuales.chat).order("creada_at", { ascending: false }).limit(MAX_DEL_CHAT)
    : consulta.in("sale_confirmation_id", [...cuales.ventas]));
  if (errorOrdenes) return null;
  const ordenes = ordenPagoVistaSchema.array().safeParse(filasOrdenes ?? []);
  if (!ordenes.success) return null;
  if (ordenes.data.length === 0) return [];

  const { data: filasReclamos, error: errorReclamos } = await supabase
    .from("ordenes_reclamos")
    .select(COLUMNAS_RECLAMO_VISTA)
    .in("orden_id", ordenes.data.map((orden) => orden.id))
    .order("abierto_at", { ascending: false });
  if (errorReclamos) return null;
  const reclamos = reclamoVistaSchema.array().safeParse(filasReclamos ?? []);
  if (!reclamos.success) return null;

  return ordenes.data.map((orden) => {
    const suyos = reclamos.data.filter((reclamo) => reclamo.orden_id === orden.id);
    return { orden, reclamo: suyos.find((reclamo) => reclamo.estado === "abierto") ?? suyos[0] ?? null };
  });
}
