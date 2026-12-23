/**
 * «Siguiendo» no anuncia distancias que nadie midió, ni dice «Estás al día» si no lo sabe.
 *
 * Las tiendas sugeridas decían «A 2 km de ti» y las publicaciones de las
 * tiendas seguidas «A 2.5 km»: dos textos fijos, iguales para todas. Las
 * consultas de esa pestaña no traen ninguna distancia (lib/home-session-data.ts).
 *
 * Y como la lista trae como mucho 50, quien sigue tiendas con más leía al final que ya
 * no había nada nuevo.
 *
 * Se pinta la pantalla real; de sus piezas, las dos que se prueban aquí
 * (la tarjeta de la publicación y el avatar) también son las reales.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, sentryEspia } from "./pruebas/cargar-real";
import { crearSupabaseFalso } from "./pruebas/supabase-falso";

const DISTANCIA = /\d\s*(km|m)\b/;
const FOTO = "https://proyecto.supabase.co/storage/v1/object/public/avatars/ana.jpg";

const tienda = (id: string, nombre: string, foto: string | null) => ({
  id, nombre, foto, trust_level: "nuevo", es_vendedor: true, seller_type: null, nombre_negocio: null,
});

const publicacion = {
  id: "p1", creador_id: "t1", titulo: "Pan de prueba", precio: 40, imagen_principal: null, categoria: "comida",
  slug: "pan-de-prueba", created_at: new Date().toISOString(), precio_negociable: false, modo_precio: "precio",
  profiles: { ...tienda("t1", "Ana", null), average_rating: null, reviews_count: 0 }, product_categories: [],
};

let datos: Record<string, unknown> = {};
const portada = cargarReal<{ HomeSession: ComponentType<Record<string, unknown>> }>("app/(marketplace)/home-session.tsx", {
  stubs: {
    "next/navigation": { useSearchParams: () => new URLSearchParams("feed=following") },
    // El real rechaza toda foto remota sin la configuración de Next. Aquí basta saber que pasa por él.
    "next/image": { default: ({ src }: { src: string }) => createElement("img", { src: `next-image:${src}` }) },
    "@/components/layout/session-data-provider": {
      SessionScroll: () => null,
      DataRetry: () => null,
      useLocationScope: () => null,
      useSessionData: () => ({ data: datos, error: null, retry: () => undefined, updatedAt: 0 }),
    },
    "@/components/auth/auth-link": {
      default: ({ href, children }: { href: string; children: unknown }) => createElement("a", { href }, children as string),
    },
    "@/components/home/store-post-options": { StorePostOptions: () => null },
    "@/components/shared/favorite-button": { FavoriteButton: () => null },
  },
  aislarEntrada: {
    reales: [
      "@vicino/shared", "@/components/home/store-post", "@/components/ui/user-avatar", "@/lib/utils",
      "@/lib/session-scope", "@/lib/university", "@/lib/comunidades/tipos", "@/lib/catalogo/estado-consulta",
    ],
  },
});

async function siguiendoCon(cambios: Record<string, unknown>): Promise<string> {
  datos = {
    feed: "following", user: { id: "u1" }, categoryCarousels: [], universityCarousels: [], all: [],
    noFollows: false, nearbyStores: [], followingPosts: [], followedStoresData: [], ...cambios,
  };
  const { HomeSession } = await portada;
  return renderToStaticMarkup(createElement(HomeSession, { ranking: null }));
}
const texto = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("las tiendas sugeridas salen con su nombre y sin distancia", async () => {
  const html = await siguiendoCon({ noFollows: true, nearbyStores: [tienda("t1", "Ana", FOTO), tienda("t2", "Beto", null)] });
  assert.match(texto(html), /Te sugerimos seguir.*Ana.*Beto/);
  assert.doesNotMatch(texto(html), DISTANCIA);
});

test("las tiendas sugeridas usan el avatar de la app: la foto por next/image o la inicial", async () => {
  const html = await siguiendoCon({ noFollows: true, nearbyStores: [tienda("t1", "Ana", FOTO), tienda("t2", "Beto", null)] });
  const fotos = [...html.matchAll(/<img[^>]*\ssrc="([^"]+)"/g)].map((hallazgo) => hallazgo[1]);
  assert.deepEqual(fotos, [`next-image:${FOTO}`]);
  assert.match(html, /<span>B<\/span>/);
});

test("las publicaciones de las tiendas seguidas salen sin distancia", async () => {
  const html = await siguiendoCon({ followingPosts: [publicacion] });
  assert.match(texto(html), /Pan de prueba/);
  assert.doesNotMatch(texto(html), DISTANCIA);
});

test("una publicación que se cobra por pieza lo dice junto al precio", async () => {
  const html = await siguiendoCon({ followingPosts: [{ ...publicacion, unidad_precio: "pieza" }] });
  assert.match(html, />\$40<span[^>]*> por pieza</);
});

/** Lo que pinta «Siguiendo» cuando las tiendas seguidas tienen ese número de publicaciones. */
async function siguiendoTiendasCon(publicaciones: number): Promise<string> {
  const { cliente } = crearSupabaseFalso({
    usuario: { id: "u1" },
    tablas: {
      store_follows: [{ store_id: "t1", profiles: tienda("t1", "Ana", null) }],
      products_services: Array.from({ length: publicaciones }, (_, i) => ({ ...publicacion, id: `p${i}`, slug: `pan-${i}` })),
    },
  });
  const { getHomeSession } = await cargarReal<typeof import("./home-session-data")>("lib/home-session-data.ts", {
    stubs: {
      "next/headers": { cookies: async () => ({ get: () => undefined }) },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@sentry/nextjs": sentryEspia(),
    },
  });
  const { value } = await getHomeSession({ feed: "following" }, { supabase: cliente, user: { id: "u1" } } as never);
  return texto(await siguiendoCon(value));
}

test("con 49 publicaciones llegaron todas: «Estás al día»", async () => {
  assert.match(await siguiendoTiendasCon(49), /Estás al día · nada nuevo por ahora/);
});

test("con 51 solo llegan 50: no dice «Estás al día», dice que son las más recientes", async () => {
  const leido = await siguiendoTiendasCon(51);
  assert.doesNotMatch(leido, /Estás al día/);
  assert.match(leido, /Las 50 más recientes · entra a una tienda para ver más/);
});

test("«Te sugerimos seguir» sale siempre en el mismo orden y nunca con la tienda propia", async () => {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: "u1" },
    tablas: { store_follows: [], profiles: [tienda("t1", "Ana", null)] },
  });
  const { getHomeSession } = await cargarReal<typeof import("./home-session-data")>("lib/home-session-data.ts", {
    stubs: {
      "next/headers": { cookies: async () => ({ get: () => undefined }) },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@sentry/nextjs": sentryEspia(),
    },
  });
  await getHomeSession({ feed: "following" }, { supabase: cliente, user: { id: "u1" } } as never);
  const sugeridas = peticiones.map(({ url }) => new URL(url)).find(({ pathname, searchParams }) =>
    pathname.endsWith("/profiles") && searchParams.get("limit") === "3");
  assert.ok(sugeridas, "pidió las sugerencias");
  assert.equal(sugeridas.searchParams.get("id"), "neq.u1");
  assert.equal(sugeridas.searchParams.get("order"), "average_rating.desc.nullslast,id.asc");
});
