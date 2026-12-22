/**
 * Recuperar la contraseña de una cuenta con segundo factor. Supabase no la
 * cambia desde una sesión sin verificar (insufficient_aal), y el enlace del
 * correo abre justo una de esas: hay que decir qué hacer, no «intenta de nuevo».
 *
 *   cd apps/web && node --import tsx --test lib/auth/recuperar-con-segundo-factor.test.ts
 */
import assert from "node:assert/strict";
import test from "node:test";
import { AuthApiError } from "@supabase/supabase-js";
import { cargarReal } from "../pruebas/cargar-real";

type Acciones = Pick<typeof import("../../app/(auth)/actions"), "cambiarPasswordRecuperada">;

async function cambiarCon(error: AuthApiError | null) {
  const acciones = await cargarReal<Acciones>("app/(auth)/actions.ts", {
    stubs: {
      "next/headers": { headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) },
      "next/navigation": { redirect: () => {} },
      "@sentry/nextjs": { captureException: () => {}, captureMessage: () => {} },
      "@/lib/supabase/admin": { createAdminClient: () => ({}) },
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: {
            getUser: async () => ({ data: { user: { id: "admin-1" } }, error: null }),
            updateUser: async () => ({ data: { user: null }, error }),
          },
        }),
      },
    },
  });
  return acciones.cambiarPasswordRecuperada("clave-nueva-de-prueba", "/buscar");
}

test("con segundo factor y la sesion sin verificar, dice donde escribir el codigo", async () => {
  const mensaje = "AAL2 session is required to update email or password when MFA is enabled.";
  const resultado = await cambiarCon(new AuthApiError(mensaje, 401, "insufficient_aal"));
  assert.match(resultado.error ?? "", /segundo factor/);
  assert.match(resultado.error ?? "", /\/admin\/segundo-factor/);
  assert.doesNotMatch(resultado.error ?? "", /AAL2|MFA/);
});

test("cualquier otro fallo conserva el mensaje de siempre", async () => {
  const resultado = await cambiarCon(new AuthApiError("Service unavailable", 503, undefined));
  assert.equal(resultado.error, "No pudimos cambiar tu contraseña. Intenta de nuevo.");
});

test("sin fallo, la contraseña queda cambiada", async () => {
  assert.deepEqual(await cambiarCon(null), { success: true, destino: "/buscar" });
});
