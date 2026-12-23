/**
 * Poner una contraseña nueva pide venir del correo de recuperacion: una sesion
 * que ya estaba abierta no basta. Lo decide el servidor, en la pagina y en la
 * accion.
 *
 * Se cargan la pagina y la accion REALES. Solo se sustituyen Next, Sentry, el
 * freno y el cliente de Supabase con la sesion.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";

type Acciones = Pick<typeof import("../actions"), "cambiarPasswordRecuperada">;
type Pagina = typeof import("./page");

const ANA = "00000000-0000-4000-8000-00000000000a";
const base64url = (texto: string): string => Buffer.from(texto, "utf8").toString("base64url");

/** Una sesion abierta con `method` hace `segundos`. */
function sesion(method: string, segundos: number): { access_token: string } {
  const amr = [{ method, timestamp: Math.floor(Date.now() / 1000) - segundos }];
  return { access_token: `${base64url("{}")}.${base64url(JSON.stringify({ sub: ANA, amr }))}.firma` };
}

function clienteCon(session: { access_token: string } | null) {
  const cambios: unknown[] = [];
  const cliente = {
    auth: {
      getUser: async () =>
        session
          ? { data: { user: { id: ANA } }, error: null }
          : { data: { user: null }, error: { name: "AuthSessionMissingError", status: 400 } },
      getSession: async () => ({ data: { session }, error: null }),
      updateUser: async (datos: unknown) => {
        cambios.push(datos);
        return { data: {}, error: null };
      },
    },
  };
  return { cambios, stub: { createClient: async () => cliente } };
}

const freno = async () => ({ ok: true });
const limites = Object.fromEntries(
  ["authRateLimit", "otpResendIpRateLimit", "otpResendRateLimit", "otpVerifyIpRateLimit", "otpVerifyRateLimit", "recuperarIpRateLimit"].map(
    (nombre) => [nombre, {}],
  ),
);

async function cambiar(session: { access_token: string } | null) {
  const { cambios, stub } = clienteCon(session);
  const acciones = await cargarReal<Acciones>("app/(auth)/actions.ts", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": stub,
      "@/lib/supabase/admin": { createAdminClient: () => { throw new Error("no hace falta"); } },
      "@/lib/rate-limit": { ...limites, enforce: freno, enforceStrict: freno, getClientIp: () => "192.0.2.1" },
      "next/headers": { headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) },
      "next/navigation": { redirect: () => { throw new Error("no debe redirigir"); } },
    },
  });
  return { cambios, resultado: await acciones.cambiarPasswordRecuperada("una-nueva", "/buscar?q=mesa") };
}

async function abrir(session: { access_token: string } | null) {
  const Formulario = () => null;
  const Enlace = () => null;
  const pagina = await cargarReal<Pagina>("app/(auth)/reset-password/page.tsx", {
    stubs: {
      "@/lib/supabase/server": clienteCon(session).stub,
      "./reset-password-form": { ResetPasswordForm: Formulario },
      "next/link": { default: Enlace },
    },
  });
  const arbol = await pagina.default({ searchParams: Promise.resolve({ next: "/buscar?q=mesa" }) });
  return {
    formularios: buscarElementos(arbol, Formulario).length,
    enlaces: buscarElementos(arbol, Enlace).map((enlace) => enlace.props?.href),
  };
}

for (const [caso, session] of Object.entries({
  "sin sesion": null,
  "sesion con contraseña de hace un minuto": sesion("password", 60),
  "sesion con Google de hace un minuto": sesion("oauth", 60),
  "recuperacion de hace 31 minutos": sesion("recovery", 31 * 60),
})) {
  test(`${caso}: no cambia la contraseña y manda a pedir otro enlace`, async () => {
    const { cambios, resultado } = await cambiar(session);
    assert.deepEqual(cambios, []);
    assert.deepEqual(resultado, { error: "El enlace venció. Solicita un nuevo enlace de recuperación." });
    assert.deepEqual(await abrir(session), {
      formularios: 0,
      enlaces: ["/forgot-password?next=%2Fbuscar%3Fq%3Dmesa"],
    });
  });
}

for (const metodo of ["recovery", "magiclink", "otp"]) {
  test(`abrio el correo hace un minuto (${metodo}): cambia la contraseña y sigue a su destino`, async () => {
    const session = sesion(metodo, 60);
    assert.deepEqual(await abrir(session), { formularios: 1, enlaces: [] });
    const { cambios, resultado } = await cambiar(session);
    assert.deepEqual(cambios, [{ password: "una-nueva" }]);
    assert.deepEqual(resultado, { success: true, destino: "/buscar?q=mesa" });
  });
}
