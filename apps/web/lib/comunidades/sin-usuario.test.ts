/**
 * Las listas de comunidades se piden por /api, que no pasa por el proxy: si Auth no contesta, el fallo les llega a ellas. A quien
 * tiene su sesión abierta no se le puede decir que entre.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { AuthApiError, AuthRetryableFetchError, AuthSessionMissingError } from "@supabase/supabase-js";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { MENSAJE_GENERICO } from "./errores";

const ID = "00000000-0000-4000-8000-000000000001";
const LECTURAS = [
  ["acciones-buscar", "buscarComunidades", { texto: "vecinos", lat: null, lng: null }],
  ["acciones-eventos", "cargarAsistentes", ID],
  ["acciones-miembros", "cargarNumeros", ID],
  ["acciones-miembros", "cargarVetados", ID],
  ["acciones-muro", "cargarEventosDePublicaciones", [ID]],
  ["acciones-muro", "cargarPublicacionesGuardadas", { cursor: null, limit: 1 }],
] as const;
const ENTRA = "Inicia sesión para continuar.";

for (const [archivo, accion, dato] of LECTURAS) {
  test(`${accion}: pide entrar a quien ya no tiene sesión, y no si Auth no contestó`, async () => {
    let error: object | null = null;
    const acciones = await cargarReal<Record<string, (dato: unknown) => Promise<{ error?: string }>>>(`app/(marketplace)/comunidades/${archivo}.ts`, {
      stubs: {
        "@sentry/nextjs": sentryEspia(),
        "next/headers": {},
        "@/lib/rate-limit": {},
        "@/lib/revalidate-session": {},
        // No trae con qué leer la base: preguntarle algo tronaría.
        "@/lib/supabase/server": { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: null }, error }) } }) },
      },
    });
    for (const [contesta, dice] of [
      [null, ENTRA],
      [new AuthSessionMissingError(), ENTRA],
      [new AuthApiError("User not found", 403, "user_not_found"), ENTRA],
      [new AuthApiError("Too many requests", 429, "over_request_rate_limit"), MENSAJE_GENERICO],
      [new AuthRetryableFetchError("fetch failed", 503), MENSAJE_GENERICO],
    ] as const) {
      error = contesta;
      assert.equal((await acciones[accion]!(dato)).error, dice, contesta?.message);
    }
  });
}
