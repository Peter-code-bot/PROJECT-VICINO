// Supabase Edge Function: crear la orden y apartar el monto de Pago al recibir.
// verify_jwt = true (supabase/config.toml). La logica esta en handler.ts.
import { depsBase } from "../_shared/pagos/arranque.ts";
import { crearManejadorReserva } from "./handler.ts";

Deno.serve(crearManejadorReserva(depsBase()));
