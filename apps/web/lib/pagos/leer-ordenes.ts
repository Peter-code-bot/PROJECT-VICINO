import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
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
  /** La orden esta en revision porque el banco de quien compro abrio una disputa. Falso si no se sabe. */
  disputaDelBanco: boolean;
}

/** Las ordenes de unas ventas, o las mas nuevas de un chat. */
export type CualesOrdenes = { ventas: readonly string[] } | { chat: string };

/** De sobra para un chat: que ninguna orden que aun se pueda reclamar quede fuera. */
const MAX_DEL_CHAT = 20;

const pasoARevisionSchema = z.object({ orden_id: z.string(), evento: z.string(), creado_at: z.string() });

/**
 * De las ordenes en revision, las que puso ahi el banco: lo dice el ultimo paso de su historial. Con un reclamo
 * abierto no se pregunta, y si el reclamo seguia abierto cuando se anoto ese paso tampoco se afirma: pudo ser el.
 * Si no se pudo leer no se sabe de ninguna, y la tarjeta solo dice que el pago esta en revision.
 */
async function lasQueAbrioElBanco(supabase: SupabaseClient<Database>, pagos: ReadonlyArray<Omit<OrdenConReclamo, "disputaDelBanco">>): Promise<ReadonlySet<string>> {
  const enRevision = pagos.filter(({ orden, reclamo }) => orden.estado === "en_disputa" && reclamo?.estado !== "abierto");
  if (enRevision.length === 0) return new Set();
  const { data } = await supabase
    .from("ordenes_historial")
    .select("orden_id, evento, creado_at")
    .in("orden_id", enRevision.map(({ orden }) => orden.id))
    .eq("a", "en_disputa")
    .order("id", { ascending: false });
  const pasos = pasoARevisionSchema.array().safeParse(data ?? []);
  if (!pasos.success) return new Set();
  return new Set(
    enRevision.flatMap(({ orden, reclamo }) => {
      const ultimo = pasos.data.find((paso) => paso.orden_id === orden.id);
      if (ultimo?.evento !== "contracargo.abierto") return [];
      const pudoSerElReclamo = !!reclamo?.resuelto_at && Date.parse(reclamo.resuelto_at) >= Date.parse(ultimo.creado_at);
      return pudoSerElReclamo ? [] : [orden.id];
    }),
  );
}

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

  const pagos = ordenes.data.map((orden) => {
    const suyos = reclamos.data.filter((reclamo) => reclamo.orden_id === orden.id);
    return { orden, reclamo: suyos.find((reclamo) => reclamo.estado === "abierto") ?? suyos[0] ?? null };
  });
  const delBanco = await lasQueAbrioElBanco(supabase, pagos);
  return pagos.map((pago) => ({ ...pago, disputaDelBanco: delBanco.has(pago.orden.id) }));
}
