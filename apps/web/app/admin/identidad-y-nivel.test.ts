/**
 * En las listas de personas del panel, la identidad revisada y el nivel que se gana
 * con actividad son dos datos, con los mismos nombres e insignias que en la app.
 * Se cargan las páginas reales.
 */
import "../../lib/vidrio/pruebas/sin-server-only.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, sentryEspia } from "../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../../lib/pruebas/supabase-falso";

const QUIEN_REVISA = "00000000-0000-4000-8000-000000000001";
const CUENTA: Fila = {
  id: "00000000-0000-4000-8000-00000000000a", nombre: "Ana Prueba", user_id: "ana-0001", username: "ana",
  foto: null, es_vendedor: true, seller_type: null, nombre_negocio: null, email: null,
  is_hidden: false, total_sales: 0, created_at: "2026-12-01T18:00:00Z",
};
const REPORTE: Fila = {
  id: "00000000-0000-4000-8000-000000000101", reason: "spam", description: null, status: "pending",
  created_at: "2026-12-21T18:00:00Z", target_id: CUENTA.id, reporter_id: null,
};

async function abrir(pagina: string, cuenta: Fila) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: QUIEN_REVISA },
    tablas: {
      user_roles: [{ user_id: QUIEN_REVISA, role: "admin" }],
      profiles: [{ ...CUENTA, ...cuenta }],
      reports: [REPORTE],
      cuentas_internas: [],
    },
  });
  const { default: Pagina } = await cargarReal<{ default: (props: object) => Promise<ReactNode> }>(pagina, {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "next/navigation": { notFound: () => assert.fail("quien revisa sí tiene acceso"), useRouter: () => ({}) },
      "next/link": { default: ({ href, children }: { href: string; children?: ReactNode }) => createElement("a", { href }, children) },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/supabase/admin": { createAdminClient: () => cliente },
      "./role-actions": { RoleActions: () => null },
      "../report-row-actions": { ReportRowActions: () => null },
    },
  });
  const html = renderToStaticMarkup(await Pagina({ searchParams: Promise.resolve({}) }));
  const pedidas = peticiones
    .filter(({ metodo, recurso }) => metodo === "GET" && recurso === "profiles")
    .flatMap(({ url }) => (new URL(url).searchParams.get("select") ?? "").split(","));
  return { html, texto: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "), pedidas };
}

for (const pagina of ["app/admin/users/page.tsx", "app/admin/moderation/users/page.tsx"]) {
  test(`${pagina}: con la identidad aprobada lleva el sello, y su nivel solo si lo ganó`, async () => {
    const sinVentas = await abrir(pagina, { is_verified: true, trust_level: "verificado", trust_points: 30 });
    assert.match(sinVentas.html, /aria-label="Verificado"/);
    assert.doesNotMatch(sinVentas.texto, /Nuevo|Activo /);
    assert.ok(sinVentas.pedidas.includes("is_verified") && sinVentas.pedidas.includes("trust_points"), "la consulta no pide la identidad o los puntos");

    const conVentas = await abrir(pagina, { is_verified: true, trust_level: "verificado", trust_points: 80 });
    assert.match(conVentas.html, /aria-label="Verificado"/);
    assert.match(conVentas.texto, /Activo /);
  });

  test(`${pagina}: con puntos y sin identificación es «Activo», nunca «Verificado»`, async () => {
    const { html, texto } = await abrir(pagina, { is_verified: false, trust_level: "verificado", trust_points: 60 });
    assert.match(texto, /Activo /);
    assert.doesNotMatch(html, /verificado/i);
  });
}

test("si la cuenta está suspendida o no se dice con otras palabras que el nivel", async () => {
  const pagina = "app/admin/moderation/users/page.tsx";
  assert.match((await abrir(pagina, { trust_level: "nuevo", trust_points: 0 })).texto, /Cuenta activa/);
  assert.match((await abrir(pagina, { trust_level: "nuevo", trust_points: 0, is_hidden: true })).texto, /Cuenta suspendida/);
});

test("en Usuarios, el nombre abre la tienda de esa persona y se dice si está suspendida", async () => {
  const pagina = "app/admin/users/page.tsx";
  const activa = await abrir(pagina, { trust_level: "nuevo", trust_points: 0 });
  assert.ok(activa.html.includes(`<a href="/vendedor/${CUENTA.id}">Ana Prueba</a>`), activa.html);
  assert.doesNotMatch(activa.texto, /Suspendida/);
  assert.ok(activa.pedidas.includes("is_hidden"), "la consulta no pide si está suspendida");
  assert.match((await abrir(pagina, { trust_level: "nuevo", trust_points: 0, is_hidden: true })).texto, /Ana Prueba Suspendida/);
});
