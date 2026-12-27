/** El Centro de ayuda contesta en la misma página, sin sesión y sin JavaScript. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CONSEJOS_DE_SEGURIDAD, temasDeAyuda } from "../../../lib/ayuda/preguntas";
import { cargarReal } from "../../../lib/pruebas/cargar-real";

const Enlace = ({ href, children, ...resto }: { href: string; children?: unknown }) => createElement("a", { href, ...resto }, children as string);
const plano = (html: string) => html.replace(/<[^>]+>/g, "").replaceAll("&amp;", "&").replaceAll("&quot;", '"');

async function pintar(ademas: Record<string, unknown> = {}) {
  const { default: Pagina } = await cargarReal<{ default: () => unknown }>("app/(marketplace)/centro-de-ayuda/page.tsx", {
    stubs: { "next/link": { default: Enlace }, "@/components/auth/auth-link": { default: Enlace }, ...ademas },
  });
  return renderToStaticMarkup(createElement(Pagina as () => null));
}

const conPagos = (encendidos: boolean) => pintar({ "@/lib/pagos/flag": { pagosHabilitado: () => encendidos } });

test("pinta cada pregunta con su respuesta, plegada y con su propio enlace", async () => {
  for (const encendidos of [false, true]) {
    const html = await conPagos(encendidos);
    const preguntas = temasDeAyuda(encendidos).flatMap((t) => t.preguntas);
    assert.equal(html.match(/<details/g)?.length, preguntas.length);
    assert.doesNotMatch(html, /<details[^>]*\sopen/);
    const texto = plano(html);
    for (const p of preguntas) {
      assert.ok(html.includes(`id="${p.id}"`), p.id);
      for (const parte of [p.pregunta, ...(p.pasos ?? []), ...(p.texto ? [p.texto] : [])]) assert.ok(texto.includes(parte), `${p.id}: ${parte}`);
      if (p.enlace) assert.ok(html.includes(`href="${p.enlace.href.replaceAll("&", "&amp;")}"`), p.enlace.href);
    }
  }
});

test("el pago con tarjeta solo se explica con los pagos encendidos", async () => {
  const [apagado, encendido] = [await conPagos(false), await conPagos(true)];
  assert.doesNotMatch(apagado, /pago-con-tarjeta|«Pagar al recibir»|Stripe/);
  assert.match(plano(apagado), /VICINO no procesa pagos ni cobra comisión por las ventas/);
  assert.match(encendido, /<h2 id="pago-con-tarjeta-titulo"[^>]*>Pago con tarjeta<\/h2>/);
  assert.doesNotMatch(plano(encendido), /VICINO no procesa pagos/);
});

test("el enlace a otro tema de la ayuda lo sigue el navegador, que lleva también el foco", async () => {
  const html = await pintar({ "@/lib/pagos/flag": { pagosHabilitado: () => true }, "@/components/auth/auth-link": { default: () => "[otra pantalla]" } });
  assert.match(html, /<a href="#pago-con-tarjeta" class="inline-flex min-h-11 [^"]*">Más sobre el pago con tarjeta<\/a>/);
  assert.ok(html.includes("[otra pantalla]"), "los demás siguen pasando por la entrada de siempre");
});

test("quien pregunta por la app encuentra ahí dónde bajarla", async () => {
  const html = await pintar({ "@/components/shared/bajar-la-app": { BajarLaApp: () => "[tiendas]" } });
  const respuestas = [...html.matchAll(/<details[^>]*id="([^"]+)"[\s\S]*?<\/details>/g)];
  assert.deepEqual(respuestas.filter(([respuesta]) => respuesta.includes("[tiendas]")).map(([, id]) => id), ["app-para-el-telefono", "no-suenan-los-avisos"]);
});

test("la página que manda el servidor no nombra ninguna tienda: la app recibe la misma", async () => {
  assert.doesNotMatch(await pintar(), /apps\.apple\.com|play\.google\.com|App Store|Google Play/);
});

test("los consejos de seguridad se leen sin abrir nada", async () => {
  const html = await pintar();
  const seguridad = html.match(/<section[^>]*id="seguridad"[\s\S]*?<\/section>/)?.[0];
  assert.ok(seguridad);
  assert.doesNotMatch(seguridad, /<details/);
  for (const consejo of CONSEJOS_DE_SEGURIDAD) assert.ok(plano(seguridad).includes(consejo), consejo);
});

test("el índice de temas lleva a cada tema y al final se puede escribir a soporte", async () => {
  for (const encendidos of [false, true]) {
    const html = await conPagos(encendidos);
    const indice = html.match(/<nav[\s\S]*?<\/nav>/)?.[0] ?? "";
    const destinos = [...indice.matchAll(/href="#([^"]+)"/g)].map(([, id]) => id);
    assert.deepEqual(destinos, ["seguridad", ...temasDeAyuda(encendidos).map((t) => t.id), "contacto"]);
    for (const id of destinos) assert.ok(html.includes(`id="${id}"`), id);
    assert.match(html.slice(html.indexOf('id="contacto"')), /href="mailto:admin@vicinomarket\.com"/);
  }
});

test("se llega desde la publicación, con los consejos a la vista", async () => {
  const { TrustCallout } = await cargarReal<{ TrustCallout: () => null }>("components/product/trust-callout.tsx", { stubs: { "next/link": { default: Enlace } } });
  assert.match(renderToStaticMarkup(createElement(TrustCallout)), /<a href="\/centro-de-ayuda#seguridad"[^>]*>[\s\S]*segur[\s\S]*<\/a>/);
});

test("también se llega desde Configuración", async () => {
  const { default: Pagina } = await cargarReal<{ default: (p: { searchParams: Promise<object> }) => Promise<unknown> }>("app/(marketplace)/configuracion/page.tsx", {
    stubs: {
      "next/link": { default: Enlace },
      "next/navigation": { redirect: (a: string) => assert.fail(`no debería redirigir a ${a}`) },
      "@/lib/supabase/server": { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "u1", email: "u1@example.com" } } }) } }) },
    },
    aislarEntrada: { reales: ["lucide-react", "@/lib/pagos/flag", "@/lib/redes/bandera-conectar"] },
  });
  const html = renderToStaticMarkup((await Pagina({ searchParams: Promise.resolve({}) })) as never);
  assert.match(html, /<a href="\/centro-de-ayuda"[^>]*>[\s\S]*?Centro de ayuda[\s\S]*?<\/a>/);
});
