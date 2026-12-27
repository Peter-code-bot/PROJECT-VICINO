/** El permiso para tratar la selfie se guarda con el Aviso que la persona tuvo delante. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../../lib/pruebas/cargar-real";
import { crearSupabaseFalso } from "../../lib/pruebas/supabase-falso";
import { conTextosLegales } from "../../lib/pruebas/textos-legales";
import { pideActualizar } from "../../lib/avisar-error";

async function montar(vigentes: string[]) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: "00000000-0000-4000-8000-00000000000a" },
    tablas: { legal_documents: vigentes.map((version) => ({ documento: "aviso", version })) },
    rpc: { registrar_consentimiento_biometrico: () => ({ status: 200, body: "fila" }) },
  });
  const { registrarConsentimientoBiometrico } = await cargarReal<typeof import("./consentimiento")>("app/actions/consentimiento.ts", {
    stubs: {
      ...conTextosLegales({ terminos: ["7.1"], aviso: ["8.4", "8.5"] }),
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
      "next/headers": { headers: async () => new Headers() },
    },
  });
  const guardadas = () => peticiones.filter(({ recurso }) => recurso.startsWith("rpc/")).map(({ cuerpo }) => (cuerpo as { p_aviso_version: string }).p_aviso_version);
  return { consentir: registrarConsentimientoBiometrico, guardadas };
}

test("se guarda la versión que se leyó, si es la que vale", async () => {
  const antes = await montar(["8.4"]);
  assert.deepEqual(await antes.consentir("8.4"), { success: true, id: "fila" });
  const despues = await montar(["8.5", "8.4"]);
  assert.deepEqual(await despues.consentir("8.5"), { success: true, id: "fila" });
  assert.deepEqual([...antes.guardadas(), ...despues.guardadas()], ["8.4", "8.5"]);
});

test("si el Aviso cambió con la pantalla abierta no se guarda nada y se pide recargar", async () => {
  const { consentir, guardadas } = await montar(["8.5", "8.4"]);
  // La segunda es una página que se abrió antes de que la acción pidiera la versión.
  for (const leida of ["8.4", undefined as unknown as string]) {
    const { error = "" } = await consentir(leida) as { error?: string };
    assert.ok(pideActualizar(error), error);
  }
  assert.deepEqual(guardadas(), []);
});

test("si vale uno que esta web no tiene, se guarda el que sí se enseñó", async () => {
  const { consentir, guardadas } = await montar(["8.6", "8.5", "8.4"]);
  assert.deepEqual(await consentir("8.5"), { success: true, id: "fila" });
  assert.deepEqual(guardadas(), ["8.5"]);
});
