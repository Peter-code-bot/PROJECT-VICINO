/**
 * Una dirección con letras codificadas no es un error: abre la publicación o dice que no está.
 * Next entrega el segmento codificado (`caf%C3%A9`), y así se busca: ninguna publicación guarda
 * acentos en su dirección (generate_product_slug los quita).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest, NextResponse } from "next/server";
import { cargarReal, sentryEspia } from "@/lib/pruebas/cargar-real";

const RUTA = "app/(marketplace)/[categoria]/[slug]/page.tsx";
const NO_ENCONTRADO = /NEXT_NOT_FOUND/;
const RARAS = ["caf%C3%A9-a1b2c3", "%C3%B1", "pan%20dulce-a1b2c3", "pan%E2%80%8B", "%F0%9F%8D%9E-a1b2c3", "%25C3"];

type Pagina = Record<"default" | "generateMetadata", (props: object) => Promise<unknown>>;

async function cargar(haySesion: boolean) {
  const buscados: unknown[] = [];
  const cadena = {
    select: () => cadena,
    neq: () => cadena,
    eq: (_columna: string, valor: unknown) => { buscados.push(valor); return cadena; },
    single: async () => ({ data: null, error: { code: "PGRST116" } }),
  };
  const pagina = await cargarReal<Pagina>(RUTA, {
    stubs: {
      "next/navigation": {
        notFound: () => { throw new Error("NEXT_NOT_FOUND"); },
        redirect: (url: string) => { throw Object.assign(new Error("NEXT_REDIRECT"), { url }); },
      },
      "@/lib/supabase/server": {
        createClient: async () => ({
          from: () => cadena,
          auth: { getUser: async () => ({ data: { user: haySesion ? { id: "u-1" } : null }, error: null }) },
        }),
      },
      "@sentry/nextjs": sentryEspia(),
    },
    aislarEntrada: { reales: ["react", "@/lib/navigation/ruta-de-ficha", "@/lib/auth/acceso-invitado", "@vicino/shared"] },
  });
  return { pagina, buscados };
}

const props = (slug: string) => ({ params: Promise.resolve({ categoria: "comida", slug }) });

test("con sesión, una dirección que no es de ninguna publicación sale como «no disponible»", async () => {
  const { pagina, buscados } = await cargar(true);
  for (const slug of RARAS) {
    assert.deepEqual(await pagina.generateMetadata(props(slug)), { title: "Publicación no disponible" }, slug);
    await assert.rejects(pagina.default(props(slug)), NO_ENCONTRADO, slug);
  }
  assert.deepEqual(buscados, RARAS.flatMap((slug) => [slug, slug]));
});

test("sin sesión manda a entrar, y no falla", async () => {
  const { pagina } = await cargar(false);
  for (const slug of RARAS) {
    assert.deepEqual(await pagina.generateMetadata(props(slug)), {}, slug);
    await assert.rejects(pagina.default(props(slug)), (error: Error & { url?: string }) => error.url?.startsWith("/login?next=") === true, slug);
  }
});

test("si lo codificado son letras de siempre, llega a la publicación", async () => {
  const { proxy } = await cargarReal<{ proxy(peticion: NextRequest): Promise<Response> }>("proxy.ts", {
    stubs: { "@/lib/supabase/middleware": { updateSession: async () => NextResponse.next() } },
  });
  const abrir = (ruta: string) => proxy(new NextRequest(`https://sintetico.invalid${ruta}`));
  const respuesta = await abrir("/comida/p%61n%2Ddulce-%611b2c3");
  assert.equal(respuesta.status, 308);
  assert.equal(respuesta.headers.get("location"), "https://sintetico.invalid/comida/pan-dulce-a1b2c3");
  for (const slug of [...RARAS, "%C3", "%C3%28", "%"]) assert.equal((await abrir(`/comida/${slug}`)).status, 200, slug);
});