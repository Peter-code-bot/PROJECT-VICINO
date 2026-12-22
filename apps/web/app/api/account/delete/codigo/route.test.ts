/** El codigo para confirmar una baja: solo al correo de la sesion, y con tope. */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "../../../../../lib/pruebas/cargar-real";

type RouteModule = typeof import("./route");

const ANA = "00000000-0000-4000-8000-00000000000a";
const BETO = "00000000-0000-4000-8000-00000000000b";

interface Opciones {
  sinSesion?: boolean;
  correo?: string | null;
  freno?: boolean;
  /** El tope de envios no esta o no contesta. */
  sinFreno?: boolean;
  error?: { status?: number; code?: string; message: string };
}

async function pedir(opciones: Opciones = {}, cuerpo: Record<string, unknown> = { userId: ANA }) {
  const sentry = sentryEspia();
  const enviados: unknown[] = [];
  const frenos: string[] = [];
  const correo = opciones.correo === undefined ? "ana@example.invalid" : opciones.correo;
  const ruta = await cargarReal<RouteModule>("app/api/account/delete/codigo/route.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: {
            getUser: async () => opciones.sinSesion
              ? { data: { user: null }, error: { message: "Auth session missing!" } }
              : { data: { user: { id: ANA, email: correo } }, error: null },
            signInWithOtp: async (datos: unknown) => {
              enviados.push(datos);
              return { data: {}, error: opciones.error ?? null };
            },
          },
        }),
      },
      "@/lib/rate-limit": {
        otpResendRateLimit: "envios",
        checkStrict: async (freno: string, quien: string) => {
          frenos.push(`${freno}|${quien}`);
          if (opciones.sinFreno) return "sin_freno";
          return opciones.freno ? "tope" : "pasa";
        },
      },
    },
  });
  const respuesta = await ruta.POST(new Request("https://vicinomarket.test/api/account/delete/codigo", {
    method: "POST",
    body: JSON.stringify(cuerpo),
  }));
  return { status: respuesta.status, cuerpo: (await respuesta.json()) as Record<string, unknown>, enviados, frenos, sentry };
}

test("manda el código al correo de la sesión, sin crear cuentas ni aceptar otro correo", async () => {
  const r = await pedir({}, { userId: ANA, email: "otra@example.invalid" });
  assert.equal(r.status, 200);
  assert.equal(r.enviados.length, 1);
  const enviado = r.enviados[0] as { email: string; options: { shouldCreateUser: boolean; emailRedirectTo: string } };
  assert.equal(enviado.email, "ana@example.invalid");
  assert.equal(enviado.options.shouldCreateUser, false);
  const regreso = new URL(enviado.options.emailRedirectTo);
  assert.equal(regreso.pathname, "/auth/callback-server");
  assert.equal(regreso.searchParams.get("next"), `/configuracion?eliminar=${ANA}`);
  assert.deepEqual(r.frenos, [`envios|baja:${ANA}`]);
});

test("sin sesión, con otra cuenta o sin correo no manda nada", async () => {
  assert.equal((await pedir({ sinSesion: true })).status, 401);
  const otra = await pedir({}, { userId: BETO });
  assert.equal(otra.status, 409);
  assert.equal(otra.cuerpo.code, "cuenta_distinta");
  assert.deepEqual(otra.enviados, []);
  const sinCorreo = await pedir({ correo: null });
  assert.equal(sinCorreo.status, 409);
  assert.equal(sinCorreo.cuerpo.code, "sin_correo");
  assert.deepEqual(sinCorreo.enviados, []);
});

test("pasado el tope de la cuenta no manda otro correo", async () => {
  const r = await pedir({ freno: true });
  assert.equal(r.status, 429);
  assert.equal(r.cuerpo.code, "limite");
  assert.deepEqual(r.enviados, []);
});

test("si el tope de envíos no contesta, no manda correo y manda a otra forma", async () => {
  const r = await pedir({ sinFreno: true });
  assert.equal(r.status, 503);
  assert.equal(r.cuerpo.code, "sin_enviar");
  assert.match(String(r.cuerpo.error), /otra forma/);
  assert.deepEqual(r.enviados, []);
  assert.equal(r.sentry.captureException.llamadas.length, 1);
});

test("dice cuántos segundos faltan cuando Auth pide esperar", async () => {
  const r = await pedir({
    error: { status: 429, code: "over_email_send_rate_limit", message: "For security purposes, you can only request this after 42 seconds." },
  });
  assert.equal(r.status, 429);
  assert.equal(r.cuerpo.code, "espera");
  assert.equal(r.cuerpo.segundos, 42);
  assert.deepEqual(r.sentry.captureException.llamadas, []);
});

test("si se acabaron los correos de la hora, lo dice y manda a otra forma", async () => {
  const r = await pedir({ error: { status: 429, code: "over_email_send_rate_limit", message: "email rate limit exceeded" } });
  assert.equal(r.status, 429);
  assert.equal(r.cuerpo.code, "limite");
  assert.match(String(r.cuerpo.error), /otra forma/);
  assert.deepEqual(
    r.sentry.captureException.llamadas.map(([, contexto]) => contexto?.level),
    ["warning"],
    "un tope del proyecto entero hay que saberlo, pero no es un fallo de la app",
  );
});

test("cualquier otro fallo se registra y no enseña el detalle", async () => {
  const r = await pedir({ error: { status: 500, message: "Error sending magic link email: smtp.interno" } });
  assert.equal(r.status, 502);
  assert.equal(r.cuerpo.code, "sin_enviar");
  assert.ok(!JSON.stringify(r.cuerpo).includes("smtp"));
  assert.deepEqual(r.sentry.captureException.llamadas.map(([, contexto]) => contexto?.level), ["error"]);
});
