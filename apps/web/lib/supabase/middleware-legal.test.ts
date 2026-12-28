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

test("lo que se manda desde una pantalla abierta no se repite en /confirmar-cuenta: se guardaría sin confirmar", async () => {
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
  // Con 307 el navegador repite la misma petición en la otra dirección; con 303 solo la abre.
  for (const [method, estado] of [["GET", 307], ["HEAD", 307], ["POST", 303]] as const) {
    const res = await updateSession(new NextRequest("https://vicinomarket.com/chat/c1", { method }));
    assert.equal(res.status, estado, method);
    assert.equal(new URL(res.headers.get("location") ?? "").pathname, "/confirmar-cuenta", method);
    assert.match(res.headers.get("set-cookie") ?? "", /sb-refreshed=token-renovado/, method);
  }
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

test("con sesión y sin términos aceptados, después de aceptarlos se vuelve a donde se iba y no a la portada", async () => {
  const { updateSession } = await cargarUpdateSession({
    data: {
      confirmed: false,
      documents: [
        { documento: "terminos", version: "1.1", confirmada: false },
        { documento: "aviso", version: "2.3", confirmada: false },
      ],
    },
    error: null,
  });
  for (const [abre, vuelve] of [
    // Es lo que abre vicinomarket.com/vende.
    ["/register?next=%2Fempezar-a-vender", "/empezar-a-vender"],
    ["/login?next=%2Fbuscar%3Fq%3Dmesa", "/buscar?q=mesa"],
    ["/register", "/"],
    ["/register?next=https%3A%2F%2Fotro.example", "/"],
    ["/register?next=%2F%2Fotro.example", "/"],
    ["/login?next=%2Flogin%3Fnext%3D%2Fvender", "/"],
    // En lo demás el destino es la propia página: su next no cuenta.
    ["/vender?next=%2Fbuscar", "/vender?next=%2Fbuscar"],
  ] as const) {
    const res = await updateSession(new NextRequest(`https://vicinomarket.com${abre}`));
    const destino = new URL(res.headers.get("location") ?? "/sin-location", "https://vicinomarket.com");
    assert.equal(destino.pathname, "/confirmar-cuenta", abre);
    assert.equal(destino.searchParams.get("next") ?? "/", vuelve, abre);
  }
});
