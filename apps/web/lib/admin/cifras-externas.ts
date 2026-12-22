import "server-only";
import * as Sentry from "@sentry/nextjs";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { enTrozos } from "./cuentas-fuera-de-metricas";
import { leerCuentasInternas } from "./cuentas-internas";

type ClienteDeServicio = SupabaseClient<Database>;

/** Cada id va dos veces en la URL (vendedor y comprador): 50 UUID son unos 3,8 KB. */
const TROZO_DE_IDS = 50;

/** Cifras de publicaciones y ventas de /admin. `null` = no se pudo leer: se pinta «—», nunca cero. */
export interface CifrasExternas {
  publicaciones: number | null;
  ventas: number | null;
  volumen: number | null;
  ventasMes: number | null;
}

/**
 * Publicaciones y ventas de /admin sin las cuentas de public.cuentas_internas.
 *
 * Publicaciones, ventas historicas y volumen salen de
 * metricas_resumen_externas(), la misma funcion de las cifras para terceros:
 * asi el panel y un reporte no pueden decir dos cosas. La funcion no da el mes
 * en curso; ese se cuenta aqui con su mismo criterio (venta completada entre
 * dos cuentas que no son internas).
 *
 * Necesita el cliente de servicio: quien llame tiene que haber comprobado antes
 * el rol de admin.
 */
export async function leerCifrasExternas(admin: ClienteDeServicio, inicioMes: string): Promise<CifrasExternas> {
  const [resumen, ventasMes] = await Promise.all([leerResumen(admin), contarVentasDesde(admin, inicioMes)]);
  return { ...resumen, ventasMes };
}

function avisar(error: unknown): void {
  Sentry.captureException(error, { tags: { action: "admin.metricas.cifras_externas" } });
}

async function leerResumen(admin: ClienteDeServicio): Promise<Omit<CifrasExternas, "ventasMes">> {
  const { data, error } = await admin.rpc("metricas_resumen_externas").single();
  if (error) {
    avisar(error);
    return { publicaciones: null, ventas: null, volumen: null };
  }
  return {
    publicaciones: data.publicaciones_visibles,
    ventas: data.ventas_entre_independientes,
    volumen: Number(data.gmv_mxn),
  };
}

/**
 * Ventas completadas desde `desde` entre cuentas que no son internas.
 *
 * El total es un conteo exacto de la base, sin traer filas. Solo se traen las
 * ventas con una cuenta interna, que son pocas, para restarlas; si PostgREST
 * las corta (1000 filas, sin avisar), no hay cifra.
 */
async function contarVentasDesde(admin: ClienteDeServicio, desde: string): Promise<number | null> {
  const [todas, internas] = await Promise.all([
    admin.from("sale_confirmations").select("id", { count: "exact", head: true })
      .eq("status", "completed").gte("completed_at", desde),
    leerCuentasInternas(admin),
  ]);
  if (todas.error || todas.count === null) {
    avisar(todas.error ?? new Error("conteo nulo de ventas del mes"));
    return null;
  }
  // leerCuentasInternas ya mando su fallo a Sentry.
  if (!internas.ok) return null;

  const trozos = await Promise.all(
    enTrozos([...internas.tipos.keys()], TROZO_DE_IDS).map((ids) => {
      const lista = `(${ids.join(",")})`;
      return admin.from("sale_confirmations").select("id", { count: "exact" })
        .eq("status", "completed").gte("completed_at", desde)
        .or(`seller_id.in.${lista},buyer_id.in.${lista}`);
    }),
  );
  const cortado = trozos.find((trozo) => trozo.error || trozo.count !== trozo.data.length);
  if (cortado) {
    avisar(cortado.error ?? new Error("ventas internas del mes incompletas"));
    return null;
  }
  // Una venta entre dos internas de trozos distintos llega dos veces: se resta una.
  const conInterna = new Set(trozos.flatMap((trozo) => trozo.data ?? []).map((venta) => venta.id));
  return Math.max(0, todas.count - conInterna.size);
}
