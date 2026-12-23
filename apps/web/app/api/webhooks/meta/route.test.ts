import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "../../../../lib/pruebas/cargar-real";
import { firmarCuerpoWebhook } from "../../../../lib/whatsapp/firma";
import { LIMITE_CUERPO_WEBHOOK_BYTES } from "../../../../lib/whatsapp/presentacion";

type Ruta = typeof import("./route");

const URL_BASE = "https://vicinomarket.com/api/webhooks/meta";
const VERIFY = "tokendeverificaciondeprueba0123456789";
const SECRETO = "app-secret-0123456789abcdef";
// Inventados. Meta escapa lo que no es ASCII: la firma es de estos bytes, no del texto.
const aviso = (object: string, texto = "\\u00bfHay pan?") =>
  `{"object":"${object}","entry":[{"id":"100200300400500","time":1766400000000,"messaging":[{"sender":{"id":"7000000000000001"},"recipient":{"id":"100200300400500"},"timestamp":1766400000000,"message":{"mid":"m_AbCdEf-_=","text":"${texto}"}}]}]}`;
const CUERPO = aviso("page");
const RESUMEN_OK = { duplicado: false, nuevos: 1, ecos: 0, estados: 0, editados: 0, eliminados: 0, sin_canal: 0, en_espera: 0, ignorados: 0, fallidos: 0 };
const firma = (cuerpo: string) => ({ "x-hub-signature-256": firmarCuerpoWebhook(cuerpo, SECRETO) });

interface Entorno {
  apagada?: boolean;
  sinVerificacion?: boolean;
  sinSecreto?: boolean;
  permitir?: boolean;
  rpc?: { data?: unknown; error?: { code?: string; message?: string } };
}

function poner(nombre: string, valor: string | undefined) {
  if (valor === undefined) delete process.env[nombre];
  else process.env[nombre] = valor;
}

async function cargar(opciones: Entorno = {}) {
  poner("NEXT_PUBLIC_VICINO_BANDEJA_META", opciones.apagada ? undefined : "1");
  poner("WHATSAPP_VERIFY_TOKEN", opciones.sinVerificacion ? undefined : VERIFY);
  poner("WHATSAPP_APP_SECRET", opciones.sinSecreto ? undefined : SECRETO);
  poner("META_VERIFY_TOKEN", undefined);
  poner("META_APP_SECRET", undefined);

  const llamadas: Array<{ name: string; args: unknown }> = [];
  const cubetas: string[] = [];
  const sentry = sentryEspia();
  const ruta = await cargarReal<Ruta>("app/api/webhooks/meta/route.ts", {
    stubs: {
      "@/lib/supabase/sin-sesion": {
        createClientSinSesion: () => ({
          rpc: async (name: string, args: unknown) => {
            llamadas.push({ name, args });
            return { data: opciones.rpc?.data ?? RESUMEN_OK, error: opciones.rpc?.error ?? null };
          },
        }),
      },
      "@/lib/rate-limit": {
        webhookMetaRateLimit: null,
        getClientIp: (h: Headers) => h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown",
        check: async (_limite: unknown, cubeta: string) => {
          cubetas.push(cubeta);
          return { success: opciones.permitir !== false };
        },
      },
      "@sentry/nextjs": sentry,
    },
  });
  return { ruta, llamadas, cubetas, sentry };
}

const pedir = (consulta: string) => new Request(`${URL_BASE}${consulta}`);
const post = (cuerpo: string, cabeceras: Record<string, string> = firma(cuerpo)) =>
  new Request(URL_BASE, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "31.13.64.1, 10.0.0.1", ...cabeceras },
    body: cuerpo,
  });
const avisosDe = (sentry: ReturnType<typeof sentryEspia>) => [...sentry.captureMessage.llamadas, ...sentry.captureException.llamadas];

test("apagada no existe: 404 al verificar y al recibir, sin tocar la base", async () => {
  const { ruta, llamadas, cubetas, sentry } = await cargar({ apagada: true });
  assert.equal((await ruta.GET(pedir(`?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=1`))).status, 404);
  assert.equal((await ruta.POST(post(CUERPO))).status, 404);
  assert.deepEqual([llamadas.length, cubetas.length, avisosDe(sentry).length], [0, 0, 0]);
});

test("GET: con el token correcto devuelve el reto tal cual, en texto plano", async () => {
  const { ruta } = await cargar();
  const r = await ruta.GET(pedir(`?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=1158201444`));
  assert.deepEqual([r.status, await r.text(), r.headers.get("cache-control")], [200, "1158201444", "no-store"]);
  assert.match(r.headers.get("content-type") ?? "", /^text\/plain/);
});

test("GET: sin token configurado 503; con otro token, otro modo o un reto raro, 403", async () => {
  assert.equal((await (await cargar({ sinVerificacion: true })).ruta.GET(pedir("?hub.mode=subscribe&hub.verify_token=x&hub.challenge=1"))).status, 503);
  const { ruta } = await cargar();
  for (const consulta of [
    "?hub.mode=subscribe&hub.verify_token=otro&hub.challenge=1",
    `?hub.mode=unsubscribe&hub.verify_token=${VERIFY}&hub.challenge=1`,
    `?hub.mode=subscribe&hub.verify_token=${VERIFY}`,
    `?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=${encodeURIComponent("<script>")}`,
  ])
    assert.equal((await ruta.GET(pedir(consulta))).status, 403, consulta);
});

test("POST: Messenger e Instagram llegan a la base con el cuerpo y la firma exactos", async () => {
  const { ruta, llamadas, cubetas } = await cargar();
  for (const cuerpo of [CUERPO, aviso("instagram")]) {
    const r = await ruta.POST(post(cuerpo));
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, ...RESUMEN_OK });
    assert.deepEqual(llamadas.at(-1), {
      name: "ingerir_webhook_meta",
      args: { p_firma: firma(cuerpo)["x-hub-signature-256"], p_cuerpo: cuerpo },
    });
  }
  assert.match(cubetas[0] ?? "", /^meta-webhook:[A-Za-z0-9_-]{22}$/, "la cubeta del freno no lleva la IP");
});

test("POST: sin firma o con una firma falsa, 401 sin tocar la base ni avisar", async () => {
  const { ruta, llamadas, sentry } = await cargar();
  assert.equal((await ruta.POST(post(CUERPO, {}))).status, 401);
  assert.equal((await ruta.POST(post(CUERPO, { "x-hub-signature-256": `sha256=${"0".repeat(64)}` }))).status, 401);
  assert.equal((await ruta.POST(post(CUERPO, firma(aviso("page", "otro"))))).status, 401);
  assert.deepEqual([llamadas.length, avisosDe(sentry).length], [0, 0]);
});

test("POST: lo que no es un aviso de mensajes no llega a la base", async () => {
  const { ruta, llamadas, sentry } = await cargar();
  for (const malo of ["{no es json", "[1,2,3]", '{"entry":[]}']) assert.equal((await ruta.POST(post(malo))).status, 400, malo);
  assert.deepEqual(avisosDe(sentry), []);
  // WhatsApp tiene su propia direccion: si alguien la apunta aqui, no se guarda en la tabla equivocada, y se avisa
  // porque Meta da el mensaje por entregado.
  const otro = await ruta.POST(post(aviso("whatsapp_business_account")));
  assert.deepEqual([otro.status, await otro.json()], [200, { ok: true, ignorado: true }]);
  assert.equal(llamadas.length, 0);
  assert.equal(avisosDe(sentry).length, 1);
  assert.match(String(avisosDe(sentry)[0]?.[0]), /whatsapp_business_account/);
});

test("POST: mas de 3 MB se rechaza por cabecera y por bytes reales; con el freno puesto, 429", async () => {
  const { ruta, llamadas } = await cargar();
  assert.equal((await ruta.POST(post(CUERPO, { ...firma(CUERPO), "content-length": String(LIMITE_CUERPO_WEBHOOK_BYTES + 1) }))).status, 413);
  const grande = `{"object":"page","relleno":"${"x".repeat(LIMITE_CUERPO_WEBHOOK_BYTES)}"}`;
  assert.equal((await ruta.POST(post(grande, { "x-hub-signature-256": `sha256=${"a".repeat(64)}` }))).status, 413);
  assert.equal(llamadas.length, 0);
  const frenada = await cargar({ permitir: false });
  assert.equal((await frenada.ruta.POST(post(CUERPO))).status, 429);
  assert.equal(frenada.llamadas.length, 0);
});

test("POST: sin secreto en el servidor, 503 y aviso", async () => {
  const { ruta, llamadas, sentry } = await cargar({ sinSecreto: true });
  assert.equal((await ruta.POST(post(CUERPO))).status, 503);
  assert.deepEqual([llamadas.length, avisosDe(sentry).length], [0, 1]);
});

test("POST: cada error de la base tiene su respuesta y siempre deja aviso", async () => {
  for (const [code, status] of [
    ["P0401", 401],
    ["22023", 400],
    ["55000", 503],
    ["42501", 500],
    ["57P01", 500],
  ] as const) {
    const { ruta, sentry } = await cargar({ rpc: { error: { code, message: "sintetico" } } });
    assert.equal((await ruta.POST(post(CUERPO))).status, status, code);
    assert.equal(avisosDe(sentry).length, 1, code);
    assert.deepEqual((avisosDe(sentry)[0]?.[1] as { tags: object }).tags, { route: "webhooks/meta", codigo: code });
  }
});

test("POST: un evento que la base no pudo guardar contesta 200, pero alguien se entera", async () => {
  const { ruta, sentry } = await cargar({ rpc: { data: { ...RESUMEN_OK, nuevos: 0, fallidos: 2, codigo: "23514" } } });
  assert.equal((await ruta.POST(post(CUERPO))).status, 200, "con otro estado Meta lo repetiria igual y daria de baja la pagina");
  assert.equal(avisosDe(sentry).length, 1);
  const contexto = sentry.captureMessage.llamadas[0]?.[1] as { level: string; tags: object };
  assert.deepEqual([contexto.level, contexto.tags], ["error", { route: "webhooks/meta", codigo: "23514" }]);
});

test("POST: si otra app atiende la cuenta, se avisa: por eso no llegan sus mensajes", async () => {
  const { ruta, sentry } = await cargar({ rpc: { data: { ...RESUMEN_OK, nuevos: 0, en_espera: 1 } } });
  assert.equal((await ruta.POST(post(CUERPO))).status, 200);
  assert.match(String(sentry.captureMessage.llamadas[0]?.[0]), /otra app/);
});

test("POST: una forma inesperada del resumen contesta 200 y avisa", async () => {
  const { ruta, sentry } = await cargar({ rpc: { data: { raro: true } } });
  const r = await ruta.POST(post(CUERPO));
  assert.deepEqual([r.status, await r.json()], [200, { ok: true }]);
  assert.equal(avisosDe(sentry).length, 1);
});
