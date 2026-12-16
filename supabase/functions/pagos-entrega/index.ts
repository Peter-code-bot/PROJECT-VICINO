// Supabase Edge Function: cobro con el codigo de entrega de Pago al recibir.
// verify_jwt = true (supabase/config.toml). La logica esta en handler.ts.
import { depsBase } from "../_shared/pagos/arranque.ts";
import { crearManejadorEntrega } from "./handler.ts";

Deno.serve(crearManejadorEntrega(depsBase()));
