/**
 * Si no se pueden leer los perfiles de quienes reportaron, el panel ensena «?».
 * Aqui se comprueba que ademas llega el aviso a Sentry, sin decir de quien, y
 * que la cola de reportes se sigue viendo.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../pruebas/supabase-falso";

type Modulo = typeof import("./reporteros");
type Cliente = Parameters<Modulo["reporterosPorId"]>[0];

const QUIEN_REPORTO = "00000000-0000-4000-8000-00000000000b";
const REPORTADO = "00000000-0000-4000-8000-00000000000a";
const FALLO = { status: 500, body: { code: "XX000", message: "fallo sintetico" } };
const AVISO = { tags: { action: "reporteros@moderation" } };

const base = (tablas: Record<string, Fila[]> = {}) =>
  crearSupabaseFalso({ usuario: { id: "00000000-0000-4000-8000-000000000001" }, tablas, errores: { profiles: FALLO } });

test("si no se pueden leer los perfiles, avisa sin decir de quien y devuelve el mapa vacio de siempre", async () => {
  const sentry = sentryEspia();
  const { reporterosPorId } = await cargarReal<Modulo>("lib/admin/reporteros.ts", { stubs: { "@sentry/nextjs": sentry } });
  const reporteros = await reporterosPorId(base().cliente as unknown as Cliente, [QUIEN_REPORTO, null]);
  assert.deepEqual([...reporteros], []);

  assert.equal(sentry.captureException.llamadas.length, 1, "nadie se entera del fallo");
  const [error, contexto] = sentry.captureException.llamadas[0]!;
  assert.equal((error as { message?: string }).message, "fallo sintetico");
  assert.deepEqual(contexto, AVISO);
  assert.ok(!JSON.stringify([error, contexto]).includes(QUIEN_REPORTO), "el aviso lleva el id de quien reporto");
});

test("si los perfiles se leen bien, no avisa", async () => {
  const sentry = sentryEspia();
  const { reporterosPorId } = await cargarReal<Modulo>("lib/admin/reporteros.ts", { stubs: { "@sentry/nextjs": sentry } });
  const { cliente } = crearSupabaseFalso({ usuario: null, tablas: { profiles: [{ id: QUIEN_REPORTO, nombre: "Ana Prueba", user_id: "ana" }] } });
  const reporteros = await reporterosPorId(cliente as unknown as Cliente, [QUIEN_REPORTO]);
  assert.equal(reporteros.get(QUIEN_REPORTO)?.nombre, "Ana Prueba");
  assert.equal(sentry.captureException.llamadas.length, 0);
});

test("la cola de reportes se sigue abriendo, con «?» y sus botones", async () => {
  const sentry = sentryEspia();
  const { cliente } = base({
    reports: [{
      id: "00000000-0000-4000-8000-000000000101", reason: "spam", description: null, status: "pending",
      created_at: "2026-12-21T18:00:00Z", target_id: REPORTADO, reporter_id: QUIEN_REPORTO,
    }],
  });
  const { default: Pagina } = await cargarReal<{ default: () => Promise<ReactNode> }>("app/admin/moderation/listings/page.tsx", {
    aislarEntrada: { reales: ["@vicino/shared", "@/components/admin/aviso-de-fallo", "@/lib/admin/reporteros", "@/lib/admin/seguridad-infantil", "@/lib/precio/leer-unidades"] },
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/auth/require-admin-or-moderator-page": { requireAdminOrModeratorPage: async () => ({ supabase: cliente, isAdmin: true }) },
      "@/lib/supabase/admin": { createAdminClient: () => cliente },
      "../report-row-actions": { ReportRowActions: () => createElement("button", null, "BOTONES") },
      "next/link": { default: ({ href, children }: { href: string; children?: ReactNode }) => createElement("a", { href }, children) },
    },
  });
  const html = renderToStaticMarkup(await Pagina());
  assert.match(html, /Reportado por:? *\?/);
  assert.match(html, /BOTONES/);
  assert.doesNotMatch(html, /No se pud|fallo sintetico/);
  assert.deepEqual(sentry.captureException.llamadas.map(([, contexto]) => contexto), [AVISO]);
});
