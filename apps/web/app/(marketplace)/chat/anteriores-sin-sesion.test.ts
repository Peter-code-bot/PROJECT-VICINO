/** Subir a los mensajes de antes cuando la sesión ya se cerró: el chat pinta lo que diga la acción, y tiene que decir qué pasó. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { AuthApiError, AuthRetryableFetchError, AuthSessionMissingError } from "@supabase/supabase-js";
import { SESION_CERRADA } from "../../../lib/auth/aviso-de-cierre";
import { SIN_LOS_ANTERIORES } from "../../../lib/chat/nucleos/anteriores";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, errorNoEsUnaFila } from "../../../lib/pruebas/supabase-falso";

test("con la sesión cerrada lo dice; si Auth no contesta no la da por cerrada, y se puede volver a pedir", async () => {
  for (const [error, dice] of [
    [null, SESION_CERRADA],
    [new AuthSessionMissingError(), SESION_CERRADA],
    [new AuthApiError("User not found", 403, "user_not_found"), SESION_CERRADA],
    [new AuthApiError("Too many requests", 429, "over_request_rate_limit"), SIN_LOS_ANTERIORES],
    [new AuthRetryableFetchError("fetch failed", 503), SIN_LOS_ANTERIORES],
  ] as const) {
    const { getMessagesBefore } = await cargarReal<typeof import("./actions")>("app/(marketplace)/chat/actions.ts", {
      stubs: {
        "@sentry/nextjs": sentryEspia(),
        "next/navigation": {},
        "next/server": {},
        "@/lib/revalidate-session": {},
        "@/lib/wallet/sincronizar": {},
        "@/lib/supabase/admin": {},
        "@/lib/rate-limit": {},
        // No trae con qué leer la base: preguntarle algo tronaría.
        "@/lib/supabase/server": { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: null }, error }) } }) },
      },
    });
    assert.deepEqual(await getMessagesBefore("c1", "2026-09-25T10:00:00Z"), { items: [], nextCursor: null, error: dice });
  }
});

test("si el chat no se pudo leer no dice que no exista: se puede volver a pedir, y se reporta", async () => {
  for (const [respuesta, dice, reportes] of [
    [{ status: 500, body: { code: "57014", message: "corte" } }, SIN_LOS_ANTERIORES, 1],
    [{ status: 406, body: errorNoEsUnaFila(0) }, "Chat no encontrado", 0],
  ] as const) {
    const reportados: unknown[] = [];
    const { mensajesAnteriores } = await cargarReal<typeof import("../../../lib/chat/nucleos/anteriores")>("lib/chat/nucleos/anteriores.ts", {
      stubs: { "@/lib/observability/reportar": { reportarError: (error: unknown) => void reportados.push(error) } },
    });
    const { cliente } = crearSupabaseFalso({ usuario: { id: "yo" }, errores: { chats: respuesta } });
    const ctx = { supabase: cliente, userId: "yo" } as unknown as Parameters<typeof mensajesAnteriores>[0];
    assert.deepEqual(await mensajesAnteriores(ctx, { chatId: "c1", cursor: "2026-09-25T10:00:00Z" }), { items: [], nextCursor: null, error: dice });
    assert.equal(reportados.length, reportes, dice);
  }
});
