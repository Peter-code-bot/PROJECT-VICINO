/**
 * A quien le rechazan la verificación se le dice por qué y qué hacer.
 *
 * Siempre leía «documento no válido», aunque el equipo hubiera escrito otro motivo.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal, espia, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../../../lib/pruebas/supabase-falso";

const VENDEDOR = { id: "00000000-0000-4000-8000-0000000000b1" };
const REVISADA = "2026-12-20T18:00:00+00:00";

/** Lo que se lee en la página con esa solicitud, y las columnas que pidió. */
async function abrir(solicitud: Fila) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: VENDEDOR,
    tablas: { trust_level_verification: [], seller_verification: [{ id: "fila", ...solicitud }] },
    rpc: { tiene_consentimiento_biometrico: () => ({ status: 200, body: true }) },
  });
  const Formulario = () => null;
  const { default: Pagina } = await cargarReal<{ default: () => Promise<ReactElement> }>("app/seller/verificacion/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "next/navigation": { redirect: espia() },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "./verification-upload": { VerificationUpload: Formulario },
    },
  });
  const props = buscarElementos(await Pagina(), Formulario)[0]?.props;
  assert.ok(props, "la página enseña el formulario");
  const { VerificationUpload } = await cargarReal<{ VerificationUpload: ComponentType<Record<string, unknown>> }>(
    "app/seller/verificacion/verification-upload.tsx",
    {
      stubs: {
        "next/navigation": { useRouter: () => ({ refresh: espia() }) },
        "@/lib/supabase/client": { createClient: () => ({}) },
      },
      aislarEntrada: { reales: ["react", "lucide-react", "@vicino/shared", "@/lib/utils"] },
    },
  );
  const pedidas = peticiones.map(({ url }) => new URL(url)).find(({ pathname }) => pathname.endsWith("/seller_verification"));
  return {
    html: renderToStaticMarkup(createElement(VerificationUpload, props)),
    columnas: pedidas?.searchParams.get("select")?.split(",") ?? [],
  };
}

const GENERAL = /No pudimos comprobar tu identidad con las fotos que enviaste\./;
const QUE_HACER = /Vuelve a subir las fotos que haya que corregir y la revisamos otra vez\./;

test("sale el motivo que escribió el equipo y qué hacer", async () => {
  const { html, columnas } = await abrir({ status: "rejected", reviewer_note: "La selfie salió borrosa", reviewed_at: REVISADA, ai_analizado_en: "2026-12-19T18:00:00+00:00" });
  assert.match(html, /Verificación rechazada/);
  assert.match(html, /Motivo: La selfie salió borrosa/);
  assert.match(html, QUE_HACER);
  assert.doesNotMatch(html, GENERAL);
  assert.ok(columnas.includes("reviewer_note"));
});

test("el motivo se pinta como texto, no como HTML", async () => {
  const { html } = await abrir({ status: "rejected", reviewer_note: "<b>borrosa</b>", reviewed_at: REVISADA, ai_analizado_en: null });
  assert.match(html, /Motivo: &lt;b&gt;borrosa&lt;\/b&gt;/);
});

for (const [caso, solicitud] of [
  ["sin motivo", { reviewer_note: null, reviewed_at: REVISADA, ai_analizado_en: null }],
  // La nota no se borra al volver a mandar las fotos: la de aquella vez no explica este rechazo.
  ["con el motivo de un rechazo anterior", { reviewer_note: "La selfie salió borrosa", reviewed_at: REVISADA, ai_analizado_en: "2026-12-21T18:00:00+00:00" }],
] as const) {
  test(`${caso}, sale el texto general`, async () => {
    const { html } = await abrir({ status: "rejected", ...solicitud });
    assert.match(html, GENERAL);
    assert.match(html, QUE_HACER);
    assert.doesNotMatch(html, /Motivo:|borrosa/);
  });
}

test("mientras la revisan dice quién, sin el motivo del rechazo anterior", async () => {
  const { html } = await abrir({
    status: "pending", reviewer_note: "La selfie salió borrosa", reviewed_at: REVISADA, ai_analizado_en: null,
    selfie_url: "selfie", ine_front_url: "frente", ine_back_url: "reverso",
  });
  assert.match(html, /Nuestro equipo la está revisando/);
  assert.doesNotMatch(html, /borrosa|admin/);
});
