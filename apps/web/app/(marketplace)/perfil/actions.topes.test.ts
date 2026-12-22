import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { formularioRecibido } from "../../../lib/pruebas/formulario-recibido";

// Los topes de largo al editar el perfil. Lo que cabe en su campo se guarda,
// tambien con saltos de linea, y pasarse se explica en espanol y con el nombre
// del campo.

type Acciones = typeof import("./actions");
const UID = "00000000-0000-4000-8000-000000000001";

interface Llamada { name: string; args: Record<string, unknown> }

async function guardar(campos: Record<string, string>) {
  const llamadas: Llamada[] = [];
  const acciones = await cargarReal<Acciones>("app/(marketplace)/perfil/actions.ts", {
    stubs: {
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: { getUser: async () => ({ data: { user: { id: UID } } }) },
          rpc: async (name: string, args: Record<string, unknown>) => {
            llamadas.push({ name, args });
            return { data: {}, error: null };
          },
        }),
      },
      "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
      "@/lib/revalidate-session": { revalidatePath: async () => undefined },
      "next/headers": { cookies: async () => ({ get: () => undefined, delete: () => undefined }) },
      "@sentry/nextjs": sentryEspia(),
    },
  });
  const enviado = new FormData();
  const negocio = { nombre: "Ana", es_vendedor: "on", seller_type: "business", nombre_negocio: "Panes Ana" };
  for (const [campo, valor] of Object.entries({ ...negocio, ...campos })) enviado.set(campo, valor);
  const resultado = await acciones.updateProfile(await formularioRecibido(enviado));
  return { resultado, llamadas };
}

/** Un texto de `largo` caracteres con 10 saltos de linea, que en el campo cuentan uno cada uno. */
const conSaltos = (largo: number) => "linea\n".repeat(10).padEnd(largo, "x");

test("la bio y la descripcion del negocio que llenan su campo se guardan con sus saltos de linea", async () => {
  const bio = conSaltos(500);
  const descripcion_negocio = conSaltos(1000);
  const { resultado, llamadas } = await guardar({ bio, descripcion_negocio });
  assert.deepEqual(resultado, { success: true });
  assert.equal(llamadas[0]?.args.p_bio, bio);
  assert.equal(llamadas[0]?.args.p_descripcion_negocio, descripcion_negocio);
});

for (const [campo, tope, aviso] of [
  ["nombre", 100, "Nombre: máximo 100 caracteres."],
  ["bio", 500, "Bio: máximo 500 caracteres."],
  ["ubicacion", 200, "Zona: máximo 200 caracteres."],
  ["nombre_negocio", 100, "Nombre del negocio: máximo 100 caracteres."],
  ["descripcion_negocio", 1000, "Descripción del negocio: máximo 1,000 caracteres."],
  ["metodos_pago_aceptados", 500, "Métodos de pago: máximo 500 caracteres."],
] as const) {
  test(`${campo}: un caracter de mas no se guarda y el aviso dice cual campo y cuanto cabe`, async () => {
    const { resultado, llamadas } = await guardar({ [campo]: "x".repeat(tope + 1) });
    assert.deepEqual(resultado, { error: aviso });
    assert.equal(llamadas.length, 0);
  });
}
