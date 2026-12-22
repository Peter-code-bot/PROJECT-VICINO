import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { cargarReal, sentryEspia, WEB } from "../../../lib/pruebas/cargar-real";

// Cuando la base rechaza el alta, el aviso tiene que hablar del dato que
// rechazó: pedir el nombre del negocio a quien escribió de más en la
// descripción lo manda a corregir lo que está bien.

type Acciones = typeof import("./actions");

const GENERAL = "No pudimos activar el Modo Vendedor. Intenta de nuevo.";
const MIGRACION = path.join(WEB, "../../supabase/migrations/20261221182000_perfiles_topes_de_largo.sql");

/** Los topes tal como los crea la migración: columna -> nombre de su CHECK. */
const TOPES = new Map(
  [...readFileSync(MIGRACION, "utf8").matchAll(/\['(profiles_\w+)',\s*'char_length\((\w+)\)/g)].map(([, tope, columna]) => [columna, tope]),
);

function topeDe(columna: string): string {
  const tope = TOPES.get(columna);
  assert.ok(tope, `la migración ya no pone tope a ${columna}`);
  return tope;
}

/** Así llega de Postgres: el nombre de la restricción solo viene en el texto. */
const restriccionRota = (nombre: string) => ({
  code: "23514",
  message: `new row for relation "profiles" violates check constraint "${nombre}"`,
});

/** Activa contra una base que contesta `error`. */
async function activarCon(error: { code: string; message: string }, tipo: "casual" | "business" = "business") {
  const sentry = sentryEspia();
  const { activarModoVendedor } = await cargarReal<Acciones>("app/(onboarding)/empezar-a-vender/actions.ts", {
    stubs: {
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: { getUser: async () => ({ data: { user: { id: "00000000-0000-4000-8000-000000000001" } } }) },
          rpc: async () => ({ data: null, error }),
        }),
      },
      "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
      "@/lib/revalidate-session": { revalidatePath: async () => assert.fail("no se activó: no hay nada que revalidar") },
      "@sentry/nextjs": sentry,
    },
  });
  const resultado = await activarModoVendedor({ categoria: "comida", tipo, nombreNegocio: "Café de Ana" });
  return { aviso: resultado.error, reportes: sentry.captureException.llamadas.length };
}

for (const [columna, esperado] of [
  ["nombre_negocio", "El nombre del negocio debe tener entre 2 y 100 caracteres."],
  ["descripcion_negocio", "La descripción admite hasta 1000 caracteres."],
  ["metodos_pago_aceptados", "Revisa los métodos de pago que seleccionaste."],
  ["foto", "No pudimos validar la foto. Intenta subirla de nuevo."],
] as const) {
  test(`si la base rechaza ${columna} por largo, el aviso habla de ese dato`, async () => {
    assert.deepEqual(await activarCon(restriccionRota(topeDe(columna))), { aviso: esperado, reportes: 1 });
  });
}

test("a quien vende sin negocio también se le dice que fue la foto", async () => {
  const { aviso } = await activarCon(restriccionRota(topeDe("foto")), "casual");
  assert.equal(aviso, "No pudimos validar la foto. Intenta subirla de nuevo.");
});

test("una restricción de otro dato da el aviso general y llega a Sentry", async () => {
  for (const nombre of [topeDe("bio"), "profiles_alta_vendedor_paso_check"]) {
    assert.deepEqual(await activarCon(restriccionRota(nombre)), { aviso: GENERAL, reportes: 1 }, nombre);
  }
});

test("un dato que falta se avisa con lo que contestó la base, sin reportarlo", async () => {
  for (const message of ["Confirma el nombre de tu negocio.", "Escribe el nombre de la tienda", "Elige una categoría válida."]) {
    assert.deepEqual(await activarCon({ code: "22023", message }), { aviso: message, reportes: 0 });
  }
});

test("a quien no terminó su perfil se le dice sin la jerga de la base", async () => {
  assert.deepEqual(await activarCon({ code: "22023", message: "Termina el onboarding para comenzar a vender." }), {
    aviso: "Termina de completar tu perfil para comenzar a vender.",
    reportes: 0,
  });
});

test("el texto del motor no llega a la persona aunque traiga el código de un dato inválido", async () => {
  assert.deepEqual(await activarCon({ code: "22023", message: "negative substring length not allowed" }), {
    aviso: "Revisa la categoría y el tipo de vendedor.",
    reportes: 0,
  });
});
