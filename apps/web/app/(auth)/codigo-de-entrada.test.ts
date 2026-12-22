import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "../../lib/pruebas/cargar-real";

type Acciones = typeof import("./actions");

/** Pide `accion` con cada correo y devuelve la cuenta que gastó de cada freno: la del correo y la de la IP. */
async function cuentasDe(accion: "verificarCodigo" | "reenviarCodigo", correos: string[]) {
  const cuentas: string[] = [];
  const freno = async (_limite: unknown, cuenta: string) => { cuentas.push(cuenta); return { ok: true }; };
  const acciones = await cargarReal<Acciones>("app/(auth)/actions.ts", {
    stubs: {
      "@/lib/rate-limit": { enforce: freno, enforceStrict: freno, getClientIp: () => "192.0.2.1" },
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: { verifyOtp: async () => ({ data: { session: {} }, error: null }), resend: async () => ({ error: null }) },
        }),
      },
      "@/lib/supabase/admin": { createAdminClient: () => assert.fail("no hace falta la llave de servicio") },
      "@/lib/session-auth": {},
      "next/headers": { headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) },
      "next/navigation": { redirect: (destino: string) => assert.fail(`redirigió a ${destino}`) },
      "@sentry/nextjs": sentryEspia(),
    },
  });
  for (const correo of correos) assert.deepEqual(await acciones[accion](correo, "123456"), { ok: true });
  return correos.map((_, i) => ({ porCorreo: cuentas[i * 2]!, porIp: cuentas[i * 2 + 1]! }));
}

for (const accion of ["verificarCodigo", "reenviarCodigo"] as const) {
  test(`${accion}: el freno cuenta por correo, y su cuenta se llama con un resumen`, async () => {
    const [una, laMisma, otra] = await cuentasDe(accion, ["ana@example.invalid", " Ana@Example.INVALID ", "beto@example.invalid"]);
    assert.equal(una!.porCorreo, laMisma!.porCorreo, "el mismo correo gasta la misma cuenta, como sea que se escriba");
    assert.notEqual(una!.porCorreo, otra!.porCorreo, "y otro correo gasta la suya");
    assert.match(una!.porCorreo, /^otp:[vr]:[A-Za-z0-9_-]{22}$/);
    assert.equal(una!.porIp, otra!.porIp, "la de la IP no cambia");
  });
}

test("verificar y reenviar llevan cuentas separadas", async () => {
  const [[verificar], [reenviar]] = await Promise.all([
    cuentasDe("verificarCodigo", ["ana@example.invalid"]),
    cuentasDe("reenviarCodigo", ["ana@example.invalid"]),
  ]);
  assert.notEqual(verificar!.porCorreo, reenviar!.porCorreo);
});
