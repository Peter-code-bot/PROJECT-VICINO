/** Contar una visita: una por persona y día, ni de quien vende ni de robots, y de dónde llegó sin guardar quién. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { AuthRetryableFetchError, AuthSessionMissingError } from "@supabase/supabase-js";
import { cargarReal, sentryEspia } from "../../../../lib/pruebas/cargar-real";

const PAN = "00000000-0000-4000-8000-000000000001";
const FLORES = "00000000-0000-4000-8000-000000000002";
const BETO = "00000000-0000-4000-8000-00000000000b";
const IP = "203.0.113.7";
const TELEFONO = "Mozilla/5.0 (iPhone; CPU iPhone OS 15_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.4 Mobile/15E148 Safari/604.1";
const FRENOS = { visitaRedRateLimit: "red", visitaDelDiaRateLimit: "dia", visitaPublicacionRateLimit: "publicacion" };

interface Mundo {
  usuario?: string | null;
  sesion?: Error | null;
  /** Cuántas caben en cada freno. */
  topes?: Partial<Record<string, number>>;
  error?: { code: string; message: string };
}

async function montar({ usuario = BETO, sesion = null, topes = {}, error }: Mundo = {}) {
  const sentry = sentryEspia();
  const contadas: Array<{ nombre: string; args: Record<string, unknown> }> = [];
  const cubetas: string[] = [];
  const gastado = new Map<string, number>();
  const quien = { usuario, sesion };
  const { POST } = await cargarReal<typeof import("./route")>("app/api/publicaciones/visita/route.ts", {
    stubs: {
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: { getUser: async () => ({ data: { user: quien.usuario ? { id: quien.usuario } : null }, error: quien.sesion }) },
        }),
      },
      "@/lib/supabase/admin": {
        createAdminClient: () => ({
          rpc: async (nombre: string, args: Record<string, unknown>) => {
            contadas.push({ nombre, args });
            return { data: true, error: error ?? null };
          },
        }),
      },
      "@/lib/rate-limit": {
        ...FRENOS,
        getClientIp: (h: Headers) => h.get("x-forwarded-for") ?? "unknown",
        enforce: async (freno: string, cubeta: string) => {
          cubetas.push(cubeta);
          const llave = `${freno}|${cubeta}`;
          const van = gastado.get(llave) ?? 0;
          if (van >= (topes[freno] ?? (freno === "dia" ? 1 : 1_000))) return { ok: false, error: "Espera." };
          gastado.set(llave, van + 1);
          return { ok: true };
        },
      },
      "@sentry/nextjs": { ...sentry, getClient: () => ({}) },
    },
  });
  const visitar = async (cuerpo: unknown = { publicacion: PAN }, cabeceras: Record<string, string> = {}) => {
    const respuesta = await POST(new Request("https://vicino.example/api/publicaciones/visita", {
      method: "POST",
      headers: { origin: "https://vicino.example", "user-agent": TELEFONO, "x-forwarded-for": IP, ...cabeceras },
      body: typeof cuerpo === "string" ? cuerpo : JSON.stringify(cuerpo),
    }));
    assert.match(respuesta.headers.get("cache-control") ?? "", /no-store/);
    return respuesta.status;
  };
  return { visitar, contadas, cubetas, sentry, quien };
}

test("cuenta la visita con su canal, y la base sabe quién es solo para no contar a quien vende", async () => {
  const { visitar, contadas } = await montar();
  assert.equal(await visitar({ publicacion: PAN, canal: "instagram" }), 204);
  assert.equal(await visitar({ publicacion: FLORES }), 204);
  assert.deepEqual(contadas, [
    { nombre: "contar_visita", args: { p_publicacion: PAN, p_visitante: BETO, p_canal: "instagram" } },
    { nombre: "contar_visita", args: { p_publicacion: FLORES, p_visitante: BETO, p_canal: undefined } },
  ]);
});

test("un canal que no está en la lista cuenta como «otro»: el texto de la dirección no llega a la base", async () => {
  const { visitar, contadas } = await montar();
  assert.equal(await visitar({ publicacion: PAN, canal: "volante-de-juan-perez" }), 204);
  assert.deepEqual(contadas.map(({ args }) => args.p_canal), ["otro"]);
});

test("la misma persona cuenta una vez al día por publicación, aunque cambie de red; otra persona cuenta aparte", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 5, 23, 30) }); // 17:30 en Puebla
  const { visitar, contadas, quien } = await montar();
  await visitar();
  await visitar({ publicacion: PAN, canal: "facebook" }, { "x-forwarded-for": "203.0.113.200" });
  t.mock.timers.tick(5 * 3_600_000); // 22:30 en Puebla: ya es otro día en Londres.
  await visitar();
  assert.equal(contadas.length, 1);
  await visitar({ publicacion: FLORES });
  assert.equal(contadas.length, 2);
  quien.usuario = "00000000-0000-4000-8000-00000000000c";
  await visitar();
  assert.equal(contadas.length, 3);
  quien.usuario = BETO;
  t.mock.timers.tick(2 * 3_600_000); // 00:30 del día siguiente.
  await visitar();
  assert.equal(contadas.length, 4);
});

test("sin sesión, uno por navegador: el mismo teléfono en la misma red cuenta una vez", async () => {
  const { visitar, contadas } = await montar({ usuario: null, sesion: new AuthSessionMissingError() });
  await visitar();
  await visitar();
  await visitar({ publicacion: PAN }, { "user-agent": TELEFONO.replace("15_4", "16_1") });
  assert.deepEqual(contadas.map(({ args }) => args.p_visitante), [undefined, undefined]);
});

test("los frenos no llevan la red, el navegador ni la cuenta a la vista", async () => {
  const { visitar, cubetas } = await montar();
  await visitar();
  assert.equal(cubetas.length, 3);
  for (const cubeta of cubetas) {
    for (const dato of [IP, BETO, "iPhone"]) assert.ok(!cubeta.includes(dato), cubeta);
  }
});

test("al tope de la red o de la publicación no cuenta, y contesta igual", async () => {
  for (const freno of ["red", "publicacion"]) {
    const { visitar, contadas } = await montar({ topes: { [freno]: 0 } });
    assert.equal(await visitar(), 204, freno);
    assert.deepEqual(contadas, [], freno);
  }
});

test("los robots no cuentan ni gastan frenos; un teléfono Cubot sí es una persona", async () => {
  const { visitar, contadas, cubetas } = await montar();
  for (const robot of [
    "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/131.0 Safari/537.36",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0 Safari/537.36",
    "Mozilla/5.0 (Linux; Android 11) Chrome/131.0 Mobile Safari/537.36 Chrome-Lighthouse",
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    "",
  ]) assert.equal(await visitar({ publicacion: PAN }, { "user-agent": robot }), 204);
  assert.deepEqual([contadas, cubetas], [[], []]);
  await visitar({ publicacion: PAN }, { "user-agent": "Mozilla/5.0 (Linux; Android 12; CUBOT NOTE 30) Chrome/131.0 Mobile Safari/537.36" });
  assert.equal(contadas.length, 1);
});

test("si no se sabe quién es porque la sesión no contesta, no cuenta: podría ser quien vende", async () => {
  const { visitar, contadas } = await montar({ usuario: null, sesion: new AuthRetryableFetchError("fetch failed", 0) });
  assert.equal(await visitar(), 204);
  assert.deepEqual(contadas, []);
});

test("solo desde la propia página y con una publicación: lo demás no llega a nada", async () => {
  const { visitar, contadas, cubetas } = await montar();
  assert.equal(await visitar({ publicacion: PAN }, { origin: "https://otra.example" }), 403);
  for (const cuerpo of ["", "{", "null", { publicacion: "123" }, { publicacion: PAN, canal: 7 }]) {
    assert.equal(await visitar(cuerpo), 400, JSON.stringify(cuerpo));
  }
  assert.deepEqual([contadas, cubetas], [[], []]);
});

test("si la base falla se reporta sin decir de quién era, y la ficha no se entera", async () => {
  const { visitar, sentry } = await montar({ error: { code: "57014", message: "canceling statement" } });
  assert.equal(await visitar(), 204);
  assert.equal(sentry.captureException.llamadas.length, 1);
  assert.doesNotMatch(JSON.stringify(sentry.captureException.llamadas), new RegExp(`${BETO}|${IP}|iPhone`));
});
