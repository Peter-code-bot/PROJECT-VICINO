// Supabase Edge Function: trabajador de Pago al recibir, lo llama pg_cron.
// verify_jwt = false (supabase/config.toml): se autentica con
// PAGOS_TRABAJADOR_SECRET. La logica esta en handler.ts.
import { depsBase } from "../_shared/pagos/arranque.ts";
import { crearManejadorTrabajador } from "./handler.ts";

Deno.serve(crearManejadorTrabajador({ ...depsBase(), ahora: Date.now, presupuestoMs: 20000 }));
