/**
 * En la app, «Abrir QR» sale al navegador del teléfono, que no tiene la sesión: el dibujo se abre sin entrar. La
 * ficha y todo lo demás la siguen pidiendo. Pasa por el proxy real, con el middleware real y sin cuenta.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { CATEGORIES } from "@vicino/shared";
import { cargarReal } from "../pruebas/cargar-real";
import { getClientIp } from "../rate-limit";

type Proxy = { proxy: (peticion: NextRequest) => Promise<Response> };
const SLUG = "publicacion-de-prueba-0a1b2c";

async function sinCuenta(ruta: string): Promise<string> {
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://example.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "anon-key-de-prueba";
  const { proxy } = await cargarReal<Proxy>("proxy.ts", {
    stubs: {
      "@supabase/ssr": {
        createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null }, error: { name: "AuthSessionMissingError" } }) } }),
      },
      "@/lib/rate-limit": { getClientIp, check: async () => ({ success: true }) },
      "../actividad/marcar-visto": { marcarVistoHoy: () => {} },
    },
  });
  const respuesta = await proxy(new NextRequest(`https://sintetico.invalid${ruta}`));
  return respuesta.headers.get("location")?.replace("https://sintetico.invalid", "") ?? "pasa";
}

test("el QR de una publicación se abre sin sesión", async () => {
  for (const { slug: categoria } of CATEGORIES.slice(0, 3)) {
    assert.equal(await sinCuenta(`/${categoria}/${SLUG}/qr?canal=impreso`), "pasa", categoria);
  }
});

test("solo esa dirección: la ficha y lo que se le parece siguen pidiendo entrar", async () => {
  for (const ruta of [
    `/ropa/${SLUG}`,
    `/ropa/${SLUG}/qr/otra`,
    `/ropa/${SLUG}/editar`,
    `/ropa/${SLUG}%2Fqr`,
    "/ropa/qr",
    `/x/ropa/${SLUG}/qr`,
    "/perfil/qr",
    "/chat/00000000-0000-4000-8000-000000000001",
  ]) {
    assert.match(await sinCuenta(ruta), /^\/login\?next=/, ruta);
  }
});

type Ruta = { GET: (peticion: Request) => Promise<Response> };

test("abierta sin sesión, la ruta no dibuja nada que no pueda ser una publicación", async () => {
  const { GET } = await cargarReal<Ruta>("app/(marketplace)/[categoria]/[slug]/qr/route.ts", {
    stubs: {
      "@sentry/nextjs": { captureException: () => assert.fail("no debería reportar nada") },
      "@/lib/rate-limit": { enforce: async () => ({ ok: true }), getClientIp: () => "ip-de-prueba", readHeavyRateLimit: {} },
    },
  });
  const pedir = async (ruta: string) => (await GET(new Request(`https://sintetico.invalid${ruta}`))).status;
  assert.equal(await pedir(`/ropa/${SLUG}/qr?canal=impreso`), 200);
  assert.equal(await pedir(`/admin/${SLUG}/qr?canal=impreso`), 404);
});
