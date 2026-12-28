/**
 * El recuadro «Nivel de Confianza» del panel dice dos cosas distintas: el nivel que
 * se gana con actividad y si el equipo aprobó la identificación. Se carga la página real.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, espia, sentryEspia } from "../../lib/pruebas/cargar-real";
import { textoDe } from "../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila } from "../../lib/pruebas/supabase-falso";

async function recuadro(perfil: Fila): Promise<string> {
  const { cliente } = crearSupabaseFalso({
    usuario: { id: "00000000-0000-4000-8000-0000000000b1" },
    tablas: { profiles: [{ average_rating: 0, reviews_count: 0, total_sales: 0, ...perfil }] },
  });
  const { default: Pagina } = await cargarReal<{ default: () => Promise<ReactElement> }>("app/seller/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "next/headers": { cookies: async () => ({ get: () => undefined }) },
      "next/navigation": { redirect: espia(), useRouter: () => ({}) },
      "@/lib/supabase/server": { createClient: async () => cliente },
    },
  });
  const html = renderToStaticMarkup(await Pagina());
  const desde = html.indexOf("Nivel de Confianza");
  assert.ok(desde > 0, "no se pintó el recuadro del nivel");
  return textoDe(html.slice(desde, html.indexOf("¿Cómo gano puntos?")).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

test("con la identidad aprobada y sin ventas: «Verificado», y todavía «Nuevo» por actividad", async () => {
  const texto = await recuadro({ is_verified: true, trust_level: "verificado", trust_points: 30 });
  assert.match(texto, /Nuevo · Verificado/);
  assert.match(texto, /Faltan 20 pts para Activo/);
});

test("con puntos y sin identificación: «Activo», y en ningún lado «Verificado»", async () => {
  const texto = await recuadro({ is_verified: false, trust_level: "verificado", trust_points: 60 });
  assert.match(texto, /Activo/);
  assert.match(texto, /Faltan 140 pts para Confiable/);
  assert.doesNotMatch(texto, /verificado/i);
});

test("las dos cosas a la vez se leen las dos", async () => {
  assert.match(await recuadro({ is_verified: true, trust_level: "estrella", trust_points: 700 }), /Estrella · Verificado/);
});
