import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { formularioRecibido } from "../../../lib/pruebas/formulario-recibido";

// Las condiciones del programa de lealtad son un texto de varios renglones que
// viaja en un FormData: sus saltos de linea cuentan uno, como en el campo.

type Acciones = typeof import("./actions");

async function guardar(condiciones: string) {
  const llamadas: Array<Record<string, unknown>> = [];
  const acciones = await cargarReal<Acciones>("app/seller/lealtad/actions.ts", {
    stubs: {
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: { getUser: async () => ({ data: { user: { id: "00000000-0000-4000-8000-000000000001" } } }) },
          rpc: async (_nombre: string, args: Record<string, unknown>) => {
            llamadas.push(args);
            return { data: null, error: null };
          },
        }),
      },
      "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
      "@/lib/wallet/sincronizar": { drenarColaWallet: async () => undefined },
      "next/cache": { revalidatePath: () => undefined },
      "next/navigation": {
        redirect: (destino: string) => {
          throw new Error(`redirect:${destino}`);
        },
      },
      "@sentry/nextjs": sentryEspia(),
    },
  });
  const enviado = new FormData();
  const programa = { nombre: "Club Ana", premio: "Un pan", meta_sellos: "10", color: "#1F5A4E", plantilla: "clasica" };
  for (const [campo, valor] of Object.entries({ ...programa, condiciones })) enviado.set(campo, valor);
  const resultado = await acciones.guardarPrograma(await formularioRecibido(enviado)).catch((e: unknown) => String(e));
  return { resultado, llamadas };
}

test("unas condiciones que llenan su campo se guardan con sus saltos de linea", async () => {
  const condiciones = "linea\n".repeat(10).padEnd(500, "x");
  const { resultado, llamadas } = await guardar(condiciones);
  assert.equal(resultado, "Error: redirect:/seller/lealtad");
  assert.equal(llamadas[0]?.p_condiciones, condiciones);
});

test("un caracter de mas no se guarda", async () => {
  const { resultado, llamadas } = await guardar("x".repeat(501));
  assert.deepEqual(resultado, { error: "Las condiciones tienen máximo 500 caracteres" });
  assert.equal(llamadas.length, 0);
});
