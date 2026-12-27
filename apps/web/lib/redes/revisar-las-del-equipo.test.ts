import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { errorDeMeta, relojDeMentira } from "../pruebas/meta-falso";
import { crearSupabaseFalso, type RespuestaFalsa } from "../pruebas/supabase-falso";

type Modulo = typeof import("./revisar-las-del-equipo");

const APP = "100000000000001";
const TODOS = ["messages", "message_echoes", "message_deliveries", "message_reads", "message_edits", "messaging_postbacks"];
const DEL_SISTEMA = "TOKEN-DEL-SISTEMA";
const deSuPagina = (pagina: string): string => `TOKEN-DE-${pagina}`;

const ENTORNO: Record<string, string | undefined> = {
  NEXT_PUBLIC_VICINO_BANDEJA_META: "1",
  META_ACCESS_TOKEN: undefined,
  WHATSAPP_ACCESS_TOKEN: DEL_SISTEMA,
  META_GRAPH_VERSION: undefined,
  WHATSAPP_GRAPH_VERSION: undefined,
  META_APP_ID: APP,
};
const antes = Object.fromEntries(Object.keys(ENTORNO).map((variable) => [variable, process.env[variable]]));
const poner = (env: Record<string, string | undefined>) => {
  for (const [variable, valor] of Object.entries(env)) {
    if (valor === undefined) delete process.env[variable];
    else process.env[variable] = valor;
  }
};
afterEach(() => poner(antes));

interface Pedida { pagina: string; ruta: string; bearer: string | null }
interface Opciones {
  env?: Record<string, string | undefined>;
  cuentas?: Array<Record<string, unknown>>;
  /** La base no contesta la lista. */
  sinBase?: RespuestaFalsa;
  /** Los avisos que Meta dice que recibe la app de cada pagina. Sin decirlo, todos. */
  avisos?: Record<string, string[] | null>;
  /** Contesta en lugar de Meta, si devuelve algo. Un Error es que no hubo respuesta. */
  enSuLugar?: (pedida: Pedida) => Response | Error | undefined;
}

/** Una de las que conecto el equipo antes de que hubiera otras: sin decir quien ni como esta. */
const cuenta = (pagina_id: string, extra: Record<string, unknown> = {}) => ({ id: `canal-${pagina_id}`, plataforma: "messenger", cuenta_id: pagina_id, pagina_id, estado: "activo", ...extra });

async function preparar({ env = {}, cuentas = [], sinBase, avisos = {}, enSuLugar = () => undefined }: Opciones = {}) {
  poner({ ...ENTORNO, ...env });
  const base = crearSupabaseFalso({ usuario: null, tablas: { canales_meta: cuentas }, errores: sinBase ? { canales_meta: sinBase } : {} });
  const [sentry, pedidas] = [sentryEspia(), [] as Pedida[]];
  const juntas = { ahora: 0, maximo: 0 };
  const hacerFetch: typeof fetch = async (entrada, opciones) => {
    opciones?.signal?.throwIfAborted();
    const [, , pagina = "", resto = ""] = new URL(String(entrada)).pathname.split("/");
    const pedida = { pagina, ruta: resto, bearer: new Headers(opciones?.headers).get("authorization")?.replace("Bearer ", "") ?? null };
    pedidas.push(pedida);
    juntas.ahora += 1;
    juntas.maximo = Math.max(juntas.maximo, juntas.ahora);
    await new Promise((listo) => setImmediate(listo));
    juntas.ahora -= 1;
    const otra = enSuLugar(pedida);
    if (otra instanceof Error) throw otra;
    if (otra) return otra;
    if (resto === "") return pedida.bearer === DEL_SISTEMA ? Response.json({ id: pagina, access_token: deSuPagina(pagina) }) : errorDeMeta(190);
    if (pedida.bearer !== deSuPagina(pagina)) return errorDeMeta(210);
    const suyos = pagina in avisos ? avisos[pagina] : TODOS;
    return Response.json({ data: [{ id: "900000000000009", subscribed_fields: ["feed"] }, ...(suyos ? [{ id: APP, subscribed_fields: suyos }] : [])] });
  };
  const { revisarLasDelEquipo } = await cargarReal<Modulo>("lib/redes/revisar-las-del-equipo.ts", {
    stubs: { "@/lib/supabase/admin": { createAdminClient: () => base.cliente }, "@sentry/nextjs": sentry },
    globales: { fetch: hacerFetch },
  });
  const enSentry = () => [sentry.captureMessage.llamadas, sentry.captureException.llamadas.map(([, contexto]) => contexto)];
  return { revisar: revisarLasDelEquipo, pedidas, juntas, enSentry, leidas: () => base.peticiones.length };
}
const NADA = [[], []];
const TITULO = "Meta ya no manda los mensajes de una cuenta que conectó el equipo, o no deja comprobarlo";
const aviso = (paginas: Record<string, string>) => [TITULO, {
  level: "error", tags: { action: "cron_redes_revision" }, fingerprint: ["cron_redes_revision", "del_equipo", ...Object.keys(paginas).sort()], extra: { paginas },
}];

test("pregunta una vez por cada página que conectó el equipo; las que conectó su tienda van por otro lado", async () => {
  const f = await preparar({ cuentas: [
    cuenta("50001"),
    // Su Instagram llega por la misma pagina.
    cuenta("50001", { id: "otra", plataforma: "instagram", cuenta_id: "17001" }),
    // En pausa sigue recibiendo: solo no puede contestar.
    cuenta("50002", { origen: "equipo", conexion: "bien", estado: "pausado" }),
    cuenta("50003", { origen: "vendedor", conexion: "bien" }),
    cuenta("50004", { origen: "equipo", conexion: "desconectada" }),
  ] });
  assert.deepEqual(await f.revisar(), { reciben: 2, conProblema: 0, pendientes: 0 });
  assert.deepEqual(f.pedidas.map(({ pagina, ruta }) => `${pagina}/${ruta}`).sort(), ["50001/", "50001/subscribed_apps", "50002/", "50002/subscribed_apps"]);
  assert.deepEqual(f.enSentry(), NADA);
});

test("si a una ya no le llegan sus avisos, o Meta no deja verla, va un solo aviso que dice cuáles y por qué", async () => {
  const f = await preparar({
    cuentas: ["50001", "50002", "50003", "50004", "50005"].map((pagina) => cuenta(pagina)),
    avisos: { "50002": null, "50003": ["messages"] },
    enSuLugar: ({ pagina, ruta }) => {
      // Ya no esta asignada al usuario del sistema: Meta contesta bien y sin su token.
      if (pagina === "50004") return Response.json({ id: pagina });
      return pagina === "50005" && ruta ? errorDeMeta(100, { mensaje: "Texto de Meta" }) : undefined;
    },
  });
  assert.deepEqual(await f.revisar(), { reciben: 1, conProblema: 4, pendientes: 0 });
  assert.deepEqual(f.enSentry(), [[aviso({ "50002": "sin_avisos", "50003": "sin_avisos", "50004": "10", "50005": "100" })], []]);
  assert.ok(!JSON.stringify(f.enSentry()).includes("Texto de Meta"));
});

test("si Meta ya no acepta el token de VICINO salen todas, y el token no va en el aviso", async () => {
  const f = await preparar({ cuentas: [cuenta("50002"), cuenta("50001")], enSuLugar: ({ bearer }) => errorDeMeta(190, { mensaje: `Malformed access token ${bearer}` }) });
  assert.deepEqual(await f.revisar(), { reciben: 0, conProblema: 2, pendientes: 0 });
  assert.deepEqual(f.enSentry(), [[aviso({ "50001": "190", "50002": "190" })], []]);
  assert.ok(!JSON.stringify(f.enSentry()).includes(DEL_SISTEMA));
});

test("un tropiezo de Meta no avisa a nadie: esa página queda pendiente", async () => {
  for (const tropiezo of [() => new TypeError("fetch failed"), () => errorDeMeta(190, { status: 500 }), () => errorDeMeta(4), () => errorDeMeta(2), () => new Response("<html></html>", { status: 502 })]) {
    for (const donde of ["", "subscribed_apps"]) {
      const f = await preparar({ cuentas: [cuenta("50001"), cuenta("50002")], enSuLugar: ({ pagina, ruta }) => (pagina === "50001" && ruta === donde ? tropiezo() : undefined) });
      assert.deepEqual(await f.revisar(), { reciben: 1, conProblema: 0, pendientes: 1 });
      assert.deepEqual(f.enSentry(), NADA);
    }
  }
});

test("si falta algo configurado lo dice y no le pregunta nada a Meta", async () => {
  for (const [falta, env] of [["META_ACCESS_TOKEN", { WHATSAPP_ACCESS_TOKEN: undefined }], ["META_APP_ID", { META_APP_ID: undefined }]] as const) {
    const f = await preparar({ env, cuentas: [cuenta("50001")] });
    assert.deepEqual(await f.revisar(), { reciben: 0, conProblema: 0, pendientes: 1 }, falta);
    assert.deepEqual(f.enSentry(), [[["No se pueden revisar las cuentas que conectó el equipo: falta algo configurado", {
      level: "error", tags: { action: "cron_redes_revision", falta }, fingerprint: ["cron_redes_revision", "del_equipo", falta],
    }]], []], falta);
    assert.deepEqual(f.pedidas, [], falta);
  }
});

test("con la bandeja apagada no lee nada; sin ninguna del equipo no hace falta tener nada configurado", async () => {
  const apagada = await preparar({ env: { NEXT_PUBLIC_VICINO_BANDEJA_META: undefined }, cuentas: [cuenta("50001")] });
  assert.equal(await apagada.revisar(), null);
  assert.deepEqual([apagada.leidas(), apagada.pedidas, apagada.enSentry()], [0, [], NADA]);

  const sinNinguna = await preparar({ env: { WHATSAPP_ACCESS_TOKEN: undefined, META_APP_ID: undefined }, cuentas: [cuenta("50003", { origen: "vendedor", conexion: "bien" })] });
  assert.equal(await sinNinguna.revisar(), null);
  assert.deepEqual([sinNinguna.pedidas, sinNinguna.enSentry()], [[], NADA]);
});

test("si la base no contesta se dice, y no lanza", async () => {
  const f = await preparar({ sinBase: { status: 500, body: { code: "57P01", message: "terminating connection" } } });
  assert.equal(await f.revisar(), null);
  assert.deepEqual(f.enSentry(), [[], [{ tags: { action: "cron_redes_revision", paso: "del_equipo" } }]]);
});

test("pregunta por unas pocas a la vez y no pasa de medio minuto", async (t) => {
  const muchas = Array.from({ length: 40 }, (_, i) => cuenta(String(50000 + i)));
  const f = await preparar({ cuentas: muchas });
  assert.deepEqual(await f.revisar(), { reciben: 40, conProblema: 0, pendientes: 0 });
  assert.ok(f.juntas.maximo > 1 && f.juntas.maximo <= 5, `${f.juntas.maximo} a la vez`);

  const reloj = relojDeMentira(t.mock);
  const lento = await preparar({ cuentas: muchas, enSuLugar: () => { reloj.pasar(700); return undefined; } });
  const { reciben, pendientes } = (await lento.revisar())!;
  assert.ok(reciben > 5 && pendientes > 5 && reciben + pendientes === 40, `${reciben} y ${pendientes}`);
  assert.ok(lento.pedidas.length <= 30_000 / 700 + 5, `${lento.pedidas.length} peticiones: cumplido el tope no se pide nada mas`);
  assert.deepEqual(lento.enSentry(), NADA);
});
