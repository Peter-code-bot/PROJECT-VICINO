// Supabase Edge Function: cancelar una orden de Pago al recibir.
// verify_jwt = true (supabase/config.toml). La logica esta en handler.ts.
import { depsBase } from "../_shared/pagos/arranque.ts";
import { crearManejadorCancelar } from "./handler.ts";

Deno.serve(crearManejadorCancelar(depsBase()));
