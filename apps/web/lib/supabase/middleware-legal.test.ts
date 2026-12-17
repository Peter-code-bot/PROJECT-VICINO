import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { cargarReal } from "../pruebas/cargar-real";

async function cargarUpdateSession(rpcResult: { data: unknown; error: unknown }) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key-de-prueba";

  return cargarReal<{
    updateSession: (request: NextRequest, nonce?: string) => Promise<Response>;
  }>("lib/supabase/middleware.ts", {
    stubs: {
      "@supabase/ssr": {
        createServerClient: (
          _url: string,
          _key: string,
          opts: { cookies: { setAll: (c: Array<{ name: string; value: string; options?: Record<string, unknown> }>) => void } },
        ) => {
          opts.cookies.setAll([{ name: "sb-refreshed", value: "token-renovado", options: { path: "/" } }]);
          return {
            auth: {
              getUser: async () => ({
                data: {
                  user: {
                    id: "00000000-0000-4000-8000-000000000001",
                    is_anonymous: false,
                    app_metadata: {},
                    user_metadata: {},
                  },
                },
                error: null,
              }),
            },
            rpc: async (fn: string) => {
              if (fn === "estado_confirmacion_legal") return rpcResult;
              return { data: null, error: null };
            },
          };
        },
      },
      "../actividad/marcar-visto": {
        marcarVistoHoy: () => {},
      },
    },
  });
}

test("updateSession devuelve 503 fail-closed (no redirect a /confirmar-cuenta) si falla estado_confirmacion_legal", async () => {
  const { updateSession } = await cargarUpdateSession({
    data: null,
    error: { message: "upstream timeout" },
  });
  const req = new NextRequest("https://vicinomarket.com/explorar");
  const res = await updateSession(req);

  assert.equal(res.status, 503);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("retry-after"), "5");
  assert.match(res.headers.get("set-cookie") ?? "", /sb-refreshed=token-renovado/);
});

test("updateSession redirige a /confirmar-cuenta cuando confirmed es false sin error", async () => {
  const { updateSession } = await cargarUpdateSession({
    data: {
      confirmed: false,
      documents: [
        { documento: "terminos", version: "1.1", confirmada: false },
        { documento: "aviso", version: "2.3", confirmada: true },
      ],
    },
    error: null,
  });
  const req = new NextRequest("https://vicinomarket.com/explorar");
  const res = await updateSession(req);

  assert.equal(res.status, 307);
  assert.match(res.headers.get("location") ?? "", /\/confirmar-cuenta/);
  assert.match(res.headers.get("set-cookie") ?? "", /sb-refreshed=token-renovado/);
});

test("updateSession continua con x-vicino-legal-confirmed cuando confirmed es true", async () => {
  const { updateSession } = await cargarUpdateSession({
    data: {
      confirmed: true,
      documents: [
        { documento: "terminos", version: "1.1", confirmada: true },
        { documento: "aviso", version: "2.3", confirmada: true },
      ],
    },
    error: null,
  });
  const req = new NextRequest("https://vicinomarket.com/explorar");
  const res = await updateSession(req);

  assert.equal(res.status, 200);
  assert.match(res.headers.get("set-cookie") ?? "", /sb-refreshed=token-renovado/);
});
