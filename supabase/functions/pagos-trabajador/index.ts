// Supabase Edge Function: trabajador de Pago al recibir, lo llama pg_cron.
// verify_jwt = false (supabase/config.toml): se autentica con
// PAGOS_TRABAJADOR_SECRET. La logica esta en handler.ts.
import { depsBase } from "../_shared/pagos/arranque.ts";
import { crearManejadorTrabajador } from "./handler.ts";

// Los dos presupuestos juntos caben en los 30 s que espera pagos_llamar_trabajador.
Deno.serve(crearManejadorTrabajador({
  ...depsBase(),
  ahora: Date.now,
  presupuestoMs: 20000,
  presupuestoCompararMs: 8000,
}));
