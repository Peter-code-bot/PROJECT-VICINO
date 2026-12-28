/**
 * Quien publica se entera, en su panel y en «Mis publicaciones», de que algo suyo está en
 * revisión y por ahora solo lo ve él: siempre con el mismo texto, sin el motivo, y sin contarlo
 * entre lo activo. Se cargan las páginas reales; la base falsa aplica los filtros de cada consulta.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, espia, sentryEspia } from "../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type OpcionesSupabaseFalso } from "../../lib/pruebas/supabase-falso";

const UNA = "Está en revisión y por ahora solo tú la ves. Si crees que es un error, escríbenos.";
const VARIAS = "Están en revisión y por ahora solo tú las ves. Si crees que es un error, escríbenos.";

const publicacion = (id: string, cambios: Fila = {}): Fila => ({
  id, titulo: `Pan ${id}`, precio: 50, modo_precio: "fijo", estatus: "disponible", is_hidden: false, categoria: "comida",
  slug: `pan-${id}`, ventas_count: 0, created_at: "2026-12-20T18:00:00Z", product_categories: [], ...cambios,
});

/** Como la base: solo las filas que pasan los filtros, y de cada una solo lo que se pidió. */
const consultar = (filas: Fila[]) => (url: URL) =>
  filas
    .filter((fila) => [...url.searchParams].every(([columna, filtro]) => {
      const valor = String(fila[columna]);
      if (!(columna in fila)) return true;
      if (filtro.startsWith("in.(")) return filtro.slice(4, -1).split(",").includes(valor);
      return filtro.startsWith("neq.") ? valor !== filtro.slice(4) : filtro.startsWith("eq.") ? valor === filtro.slice(3) : true;
    }))
    .map((fila) => Object.fromEntries(Object.entries(fila).filter(([columna]) => url.searchParams.get("select")?.includes(columna))));

async function abrir(archivo: string, filas: Fila[], { cuenta = {}, ...opciones }: { cuenta?: Fila } & Partial<OpcionesSupabaseFalso> = {}) {
  const sentry = sentryEspia();
  const menus: Record<string, unknown>[] = [];
  const perfil = { trust_level: "nuevo", trust_points: 0, average_rating: 0, reviews_count: 0, total_sales: 0, is_hidden: false, ...cuenta };
  const { cliente } = crearSupabaseFalso({
    usuario: { id: "00000000-0000-4000-8000-0000000000b1" },
    tablas: { profiles: consultar([perfil]), products_services: consultar(filas) },
    ...opciones,
  });
  const { default: Pagina } = await cargarReal<{ default: () => Promise<ReactElement> }>(archivo, {
    stubs: {
      "@sentry/nextjs": sentry,
      "next/headers": { cookies: async () => ({ get: () => undefined }) },
      "next/navigation": { redirect: espia(), useRouter: () => ({}) },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "./listing-actions": { ListingActions: (props: Record<string, unknown>) => { menus.push(props); return null; } },
    },
  });
  const html = renderToStaticMarkup(await Pagina());
  const texto = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/ \./g, ".");
  assert.doesNotMatch(texto, /report|denunci|motivo|suspendid|infring/i, "nunca dice por qué, ni quién");
  return { html, texto, menus, reportados: sentry.captureException.llamadas.length };
}

const panel = (filas: Fila[], opciones?: Parameters<typeof abrir>[2]) => abrir("app/seller/page.tsx", filas, opciones);
const lista = (filas: Fila[], opciones?: Parameters<typeof abrir>[2]) => abrir("app/seller/listings/page.tsx", filas, opciones);
const veces = (texto: string, parte: string) => texto.split(parte).length - 1;
const activas = (texto: string) => Number(/Publicaciones activas (\d+)/.exec(texto)?.[1]);

const oculta = (id: string, cambios: Fila = {}) => publicacion(id, { is_hidden: true, ...cambios });

test("el panel dice que una está en revisión, con el enlace de soporte, y no la cuenta como activa", async () => {
  const { html, texto } = await panel([publicacion("a"), oculta("b")]);
  assert.ok(texto.includes(`Una de tus publicaciones ${UNA}`), texto);
  assert.match(html, /<a [^>]*href="\/centro-de-ayuda#contacto"[^>]*>escríbenos<\/a>/);
  assert.equal(activas(texto), 1);
  assert.match(texto, /Tienes una publicación activa/);
});

test("con varias, el panel lo dice una vez y en plural; las eliminadas no cuentan", async () => {
  const { texto } = await panel([oculta("a"), oculta("b", { estatus: "pausado" }), oculta("c", { estatus: "agotado" }), oculta("d", { estatus: "eliminado" })]);
  assert.ok(texto.includes(`3 de tus publicaciones ${VARIAS}`), texto);
  assert.equal(veces(texto, "en revisión"), 1);
  assert.equal(activas(texto), 0);
  assert.match(texto, /Ninguna de tus publicaciones está activa/, "la tienda no está vacía");
});

test("sin nada en revisión, ni el panel ni la lista lo mencionan", async () => {
  const filas = [publicacion("a"), publicacion("b", { estatus: "pausado" })];
  assert.doesNotMatch((await panel(filas)).texto, /revisión/);
  assert.doesNotMatch((await lista(filas)).texto, /revisión/);
});

test("si no se pudieron contar las publicaciones, el panel no enseña un cero", async () => {
  // Un conteo puede llegar sin error y sin número.
  const sinNumero = (filtro: string, valor: string) => (url: URL) =>
    url.searchParams.get(filtro)?.includes(valor) ? { status: 404, body: null } : undefined;
  for (const [caso, fallo] of [["las activas", sinNumero("estatus", "(disponible)")], ["las que están en revisión", sinNumero("is_hidden", "true")]] as const) {
    await assert.rejects(panel([publicacion("a")], { errores: { products_services: fallo } }), /contar/, caso);
  }
});

test("con la cuenta entera en revisión, el panel lo dice una vez, no cuenta activas ni propone un siguiente paso", async () => {
  const { texto } = await panel([publicacion("a"), publicacion("b"), oculta("c")], { cuenta: { is_hidden: true } });
  assert.ok(texto.includes(`Tu cuenta ${UNA}`), texto);
  assert.equal(veces(texto, "en revisión"), 1);
  assert.equal(activas(texto), 0);
  assert.doesNotMatch(texto, /Compart|Publica lo que vendes|Ninguna de tus publicaciones/);
});

test("«Mis publicaciones» lo dice en la que está en revisión, y solo en esa", async () => {
  const { html, texto, menus } = await lista([publicacion("a"), oculta("b", { estatus: "pausado" }), publicacion("c")]);
  assert.equal(veces(texto, UNA), 1);
  assert.ok(texto.indexOf("Pan b") < texto.indexOf(UNA) && texto.indexOf(UNA) < texto.indexOf("Pan c"), "va en su fila");
  assert.match(texto, /En pausa/, "su estatus se sigue diciendo");
  assert.equal(veces(html, 'href="/centro-de-ayuda#contacto"'), 1);
  assert.deepEqual(menus.map(({ enRevision }) => enRevision), [false, true, false]);
});

test("con la cuenta entera en revisión, la lista lo dice una vez, arriba, y no en cada publicación", async () => {
  const { texto, menus } = await lista([publicacion("a"), oculta("b")], { cuenta: { is_hidden: true } });
  assert.ok(texto.includes(`Tu cuenta ${UNA}`), texto);
  assert.equal(veces(texto, "en revisión"), 1);
  assert.ok(texto.indexOf(UNA) < texto.indexOf("Pan a"));
  assert.deepEqual(menus.map(({ enRevision }) => enRevision), [true, true]);
  const vacia = await lista([], { cuenta: { is_hidden: true } });
  assert.ok(vacia.texto.includes(`Tu cuenta ${UNA}`), "también sin publicaciones");
});

test("si no se puede leer la cuenta, la lista sale igual y queda avisado", async () => {
  const caida = { status: 503, body: { code: "PGRST002", message: "sin base", details: null, hint: null } };
  const { texto, reportados } = await lista([publicacion("a"), oculta("b")], { errores: { profiles: caida } });
  assert.match(texto, /Pan a/);
  assert.equal(veces(texto, UNA), 1);
  assert.equal(reportados, 1);
});
