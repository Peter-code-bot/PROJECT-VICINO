// Supabase Edge Function: alta del vendedor en el proveedor de Pago al recibir.
// verify_jwt = true (supabase/config.toml). La logica esta en handler.ts.
import { depsBase } from "../_shared/pagos/arranque.ts";
import { crearManejadorAlta } from "./handler.ts";

Deno.serve(crearManejadorAlta(depsBase()));
