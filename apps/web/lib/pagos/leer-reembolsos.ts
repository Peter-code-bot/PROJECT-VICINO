import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/types/database.types";
// Rutas relativas: scripts/test-historial-data.ts llega aqui desde la raiz, y alli «@/» no existe.
import { reportarError } from "../observability/reportar";
import { pagosHabilitado } from "./flag";
import { reembolsoDe, type Reembolsos } from "./reembolsos";

const filasSchema = z.array(
  z.object({
    sale_confirmation_id: z.string().nullable(),
    monto_capturado: z.number().int().nonnegative(),
    monto_reembolsado: z.number().int().nonnegative(),
  }),
);

/**
 * Lo devuelto de las ventas de una persona, como quien vende o como quien compra. Con los pagos apagados no pregunta
 * nada. Nunca lanza: `null` es que no se pudo leer, y ahi quien llama no puede afirmar un total.
 */
export async function leerReembolsos(
  supabase: SupabaseClient<Database>,
  parte: "seller_id" | "buyer_id",
  personaId: string,
): Promise<Reembolsos | null> {
  if (!pagosHabilitado()) return {};
  try {
    const { data } = await supabase
      .from("ordenes_pago")
      .select("sale_confirmation_id, monto_capturado, monto_reembolsado")
      .throwOnError()
      .eq(parte, personaId)
      .gt("monto_reembolsado", 0)
      // Un cobro que llego tarde se devuelve sin que la venta se complete.
      .not("cobrada_at", "is", null);
    return Object.fromEntries(
      filasSchema.parse(data).flatMap((orden) => {
        const reembolso = reembolsoDe(orden);
        return orden.sale_confirmation_id && reembolso ? [[orden.sale_confirmation_id, reembolso] as const] : [];
      }),
    );
  } catch (error: unknown) {
    reportarError(error, { tags: { action: "leerReembolsos" } });
    return null;
  }
}
