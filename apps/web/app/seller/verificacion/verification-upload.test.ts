/**
 * Lo que lee quien ya tiene su verificación aprobada.
 *
 * A todo el mundo le decía «Verificación aprobada automáticamente por IA», sin
 * saber quién la aprobó. La aprobación automática nace apagada
 * (VERIFICACION_APROBACION_AUTOMATICA, en app/actions/verify-document.ts).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, espia } from "../../../lib/pruebas/cargar-real";

test("a quien ya está aprobado no le dice que lo aprobó la IA", async () => {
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
  const html = renderToStaticMarkup(createElement(VerificationUpload, {
    userId: "00000000-0000-4000-8000-0000000000b1",
    yaConsintio: true,
    verification: null,
    sellerVerification: { id: "fila", status: "approved" },
  }));
  assert.match(html, />Verificación aprobada<\/span>/);
});
