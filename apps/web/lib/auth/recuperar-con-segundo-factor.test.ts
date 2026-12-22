/**
 * Recuperar la contraseña de una cuenta con segundo factor. Supabase no la
 * cambia desde una sesión sin verificar (insufficient_aal), y el enlace del
 * correo abre justo una de esas: hay que decir qué hacer, no «intenta de nuevo».
 *
 * La contraseña nueva pide además venir del correo (usuarioEnRecuperacion). Al
 * escribir el código, Supabase suma su marca a la sesión y deja la del correo.
 *
 *   cd apps/web && node --import tsx --test lib/auth/recuperar-con-segundo-factor.test.ts
 */
import assert from "node:assert/strict";
import test from "node:test";
import { AuthApiError } from "@supabase/supabase-js";
import { cargarReal } from "../pruebas/cargar-real";

type Acciones = Pick<typeof import("../../app/(auth)/actions"), "cambiarPasswordRecuperada">;

/** Una sesión de hace un minuto con esas marcas, como las apunta Supabase. */
function sesion(...metodos: string[]) {
  const timestamp = Math.floor(Date.now() / 1000) - 60;
  const claims = { sub: "admin-1", amr: metodos.map((method) => ({ method, timestamp })) };
  const parte = (valor: object) => Buffer.from(JSON.stringify(valor), "utf8").toString("base64url");
  return { access_token: `${parte({})}.${parte(claims)}.firma` };
}

async function cambiarCon(error: AuthApiError | null, session = sesion("recovery")) {
  const cambios: unknown[] = [];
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
            getSession: async () => ({ data: { session }, error: null }),
            updateUser: async (datos: unknown) => {
              cambios.push(datos);
              return { data: { user: null }, error };
            },
          },
        }),
      },
    },
  });
  return { cambios, resultado: await acciones.cambiarPasswordRecuperada("clave-nueva-de-prueba", "/buscar") };
}

test("con segundo factor y la sesion sin verificar, dice donde escribir el codigo", async () => {
  const mensaje = "AAL2 session is required to update email or password when MFA is enabled.";
  const { resultado } = await cambiarCon(new AuthApiError(mensaje, 401, "insufficient_aal"));
  assert.match(resultado.error ?? "", /segundo factor/);
  assert.match(resultado.error ?? "", /\/admin\/segundo-factor/);
  assert.doesNotMatch(resultado.error ?? "", /AAL2|MFA/);
});

test("cualquier otro fallo conserva el mensaje de siempre", async () => {
  const { resultado } = await cambiarCon(new AuthApiError("Service unavailable", 503, undefined));
  assert.equal(resultado.error, "No pudimos cambiar tu contraseña. Intenta de nuevo.");
});

test("escrito el código, la sesión sigue siendo la del correo y la contraseña queda cambiada", async () => {
  const { cambios, resultado } = await cambiarCon(null, sesion("totp", "recovery"));
  assert.deepEqual(resultado, { success: true, destino: "/buscar" });
  assert.equal(cambios.length, 1);
});

test("el código no sustituye al correo: una sesión que ya estaba abierta no la cambia", async () => {
  const { cambios, resultado } = await cambiarCon(null, sesion("totp", "password"));
  assert.match(resultado.error ?? "", /enlace venció/);
  assert.deepEqual(cambios, []);
});
