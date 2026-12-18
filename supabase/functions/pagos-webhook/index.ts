// Supabase Edge Function: webhook de Stripe Connect para Pago al recibir.
// verify_jwt = false (supabase/config.toml): se autentica con la firma
// (STRIPE_WEBHOOK_SECRET). La logica esta en handler.ts.
import { depsBase } from "../_shared/pagos/arranque.ts";
import { crearManejadorWebhook } from "./handler.ts";

Deno.serve(crearManejadorWebhook(depsBase()));
