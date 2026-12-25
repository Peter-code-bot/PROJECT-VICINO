/**
 * La puerta de la revision diaria, su horario y sus topes de tiempo. Lo que revisa de cada cuenta, con la base de
 * verdad, esta en scripts/test-revisar-mis-redes.ts.
 */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, test, type TestContext } from "node:test";
import { NextRequest } from "next/server";
import { WEB, cargarReal, sentryEspia } from "../../../../lib/pruebas/cargar-real";
import { errorDeMeta, metaFalso, relojDeMentira } from "../../../../lib/pruebas/meta-falso";
import { crearSupabaseFalso } from "../../../../lib/pruebas/supabase-falso";

type Ruta = typeof import("./route");
type Cofre = typeof import("../../../../lib/redes/cofre");

const RUTA = "/api/cron/redes-revision";
const AVISOS = ["messages", "message_echoes", "message_deliveries", "message_reads", "message_edits", "messaging_postbacks"];
const ENTORNO: Record<string, string | undefined> = {
  NEXT_PUBLIC_VICINO_CONECTAR_REDES: "1",
  NEXT_PUBLIC_VICINO_BANDEJA_META: "1",
  NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP: undefined,
  CRON_SECRET: randomBytes(16).toString("hex"),
  META_APP_ID: "100000000000001",
  META_APP_SECRET: randomBytes(16).toString("hex"),
  META_GRAPH_VERSION: "v27.0",
  REDES_LLAVE_MAESTRA_1: randomBytes(32).toString("base64"),
  REDES_LLAVE_MAESTRA_ACTIVA: "1",
};
const antes = Object.fromEntries(Object.keys(ENTORNO).map((variable) => [variable, process.env[variable]]));
const poner = (env: Record<string, string | undefined>) => {
  for (const [variable, valor] of Object.entries(env)) {
    if (valor === undefined) delete process.env[variable];
    else process.env[variable] = valor;
  }
};
afterEach(() => poner(antes));

const unRato = () => new Promise<void>((listo) => setImmediate(listo));
const nunca = () => new Promise<never>(() => {});

interface Opciones {
  env?: Record<string, string | undefined>;
  /** Cuantas paginas conectadas toca revisar. */
  cuantas?: number;
  /** Contesta en lugar de la base, si devuelve algo. */
  enLaBase?: (funcion: string) => unknown;
  /** Antes de que la base conteste como esta una cuenta. */
  alLeer?: () => void;
  /** Antes de que conteste Meta. */
  enMeta?: () => Response | undefined | void;
}

/** La ruta de verdad, con una base que contesta lo que se le diga y un Meta donde todo sigue bien. */
async function preparar({ env = {}, cuantas = 0, enLaBase = () => undefined, alLeer = () => undefined, enMeta = () => undefined }: Opciones = {}) {
  poner({ ...ENTORNO, ...env });
  const paginas = Array.from({ length: cuantas }, (_, i) => ({ id: String(500000000000000 + i) }));
  const meta = metaFalso({ app: ENTORNO.META_APP_ID!, secreto: ENTORNO.META_APP_SECRET!, regreso: "", paginas, enSuLugar: enMeta });
  for (const { id } of paginas) meta.avisos.set(id, AVISOS);

  const cofre = await cargarReal<Cofre>("lib/redes/cofre.ts");
  const cuentas = paginas.map(({ id: pagina }) => ({ fila: randomUUID(), tienda: randomUUID(), canal: randomUUID(), pagina }));
  const porRevisar = cuentas.map(({ fila, tienda, canal }) => ({
    llave_id: fila, red: "messenger", canal_id: canal, negocio_id: tienda,
    llave_cifrada: cofre.cifrarLlave(new cofre.Llave(meta.llave), { fila, tienda, red: "messenger" }, ENTORNO),
  }));
  const pedidas: Array<[string, unknown]> = [];
  const visto = { creados: 0, leidas: 0 };
  const tablas = crearSupabaseFalso({ usuario: null, tablas: {
    // Las de una tienda; o quien recibe por una pagina, que se mira cuando no se supo como quedo.
    canales_meta: ({ searchParams }) => {
      const es = (columna: string, valor: string): boolean => searchParams.get(columna) === `eq.${valor}`;
      if (searchParams.has("negocio_id")) {
        visto.leidas += 1;
        alLeer();
      }
      return cuentas.filter(({ tienda, pagina }) => es("negocio_id", tienda) || es("pagina_id", pagina))
        .map(({ tienda, canal, pagina }) => ({ id: canal, negocio_id: tienda, plataforma: "messenger", cuenta_id: pagina, pagina_id: pagina, origen: "vendedor", conexion: "bien" }));
    },
  } }).cliente;
  const rpc = async (funcion: string, argumentos?: unknown) => {
    pedidas.push([funcion, argumentos]);
    const enSuLugar = await enLaBase(funcion);
    if (enSuLugar !== undefined) return enSuLugar;
    return { data: funcion === "llaves_de_red_por_revisar" ? porRevisar : funcion === "anotar_conexion_de_red", error: null };
  };
  /** Cuantas peticiones a Meta hubo a la vez, como mucho. */
  const juntas = { ahora: 0, maximo: 0 };
  const hacerFetch: typeof fetch = async (entrada, opciones) => {
    juntas.ahora += 1;
    juntas.maximo = Math.max(juntas.maximo, juntas.ahora);
    try {
      await unRato();
      return await meta.fetch(entrada, opciones);
    } finally {
      juntas.ahora -= 1;
    }
  };
  const sentry = sentryEspia();
  const ruta = await cargarReal<Ruta>("app/api/cron/redes-revision/route.ts", {
    stubs: {
      "@/lib/supabase/admin": { createAdminClient: () => { visto.creados += 1; return { rpc, from: tablas.from }; } },
      "@sentry/nextjs": sentry,
    },
    globales: { fetch: hacerFetch },
  });
  const llamar = async (autorizacion: string | null = `Bearer ${ENTORNO.CRON_SECRET}`, metodo: "GET" | "POST" = "GET") => {
    const r = await ruta[metodo](new NextRequest(`https://vicino.example${RUTA}`, { method: metodo, headers: autorizacion === null ? {} : { authorization: autorizacion } }));
    return { status: r.status, cuerpo: (await r.json()) as Record<string, unknown> };
  };
  const anotadas = () => pedidas.filter(([funcion]) => funcion === "anotar_conexion_de_red").length;
  return { ruta, llamar, meta, sentry, pedidas, anotadas, juntas, visto };
}

const CEROS = { ok: true, revisadas: 0, caidas: 0, prendidas: 0, recifradas: 0, porRecifrar: 0, pendientes: 0 };

test("solo con el secreto del reloj: sin configurar 500, con otra cabecera 401, y no lee nada", async () => {
  for (const vacio of [undefined, ""]) {
    const f = await preparar({ env: { CRON_SECRET: vacio } });
    assert.deepEqual(await f.llamar("Bearer "), { status: 500, cuerpo: { ok: false, error: "CRON_SECRET not configured" } });
    assert.equal(f.visto.creados, 0);
  }
  const f = await preparar({ cuantas: 1 });
  const secreto = ENTORNO.CRON_SECRET!;
  for (const otra of [null, "", "Bearer", secreto, `Bearer ${"x".repeat(secreto.length)}`, `Bearer ${secreto}x`, `Bearer ${secreto.slice(1)}`, `bearer ${secreto}`]) {
    for (const metodo of ["GET", "POST"] as const) {
      assert.deepEqual(await f.llamar(otra, metodo), { status: 401, cuerpo: { ok: false, error: "unauthorized" } }, String(otra?.replace(secreto, "…")));
    }
  }
  assert.deepEqual([f.visto.creados, f.meta.peticiones.length], [0, 0]);
  for (const metodo of ["GET", "POST"] as const) assert.equal((await f.llamar(undefined, metodo)).status, 200);
});

test("apagadas las tres banderas no lee nada; con cualquiera encendida, revisa", async () => {
  const apagadas = { NEXT_PUBLIC_VICINO_CONECTAR_REDES: "0", NEXT_PUBLIC_VICINO_BANDEJA_META: undefined, NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP: undefined };
  const f = await preparar({ env: apagadas, cuantas: 1 });
  assert.deepEqual(await f.llamar(), { status: 200, cuerpo: { ok: true, omitido: "redes_apagadas" } });
  assert.deepEqual([f.visto.creados, f.pedidas], [0, []]);
  for (const bandera of Object.keys(apagadas)) {
    const g = await preparar({ env: { ...apagadas, [bandera]: "1" }, cuantas: 1 });
    assert.deepEqual(await g.llamar(), { status: 200, cuerpo: { ...CEROS, revisadas: 1 } }, bandera);
  }
});

test("Vercel la llama una vez al dia, a una hora en la que no llama a otra", () => {
  const { crons } = JSON.parse(readFileSync(path.join(WEB, "vercel.json"), "utf8")) as { crons: { path: string; schedule: string }[] };
  const suyos = crons.filter((c) => c.path === RUTA);
  assert.equal(suyos.length, 1);
  assert.match(suyos[0]!.schedule, /^\d+ \d+ \* \* \*$/);
  // En el plan gratuito Vercel la puede empezar en cualquier minuto de esa hora.
  const hora = (schedule: string) => schedule.split(" ")[1];
  assert.deepEqual(crons.filter((c) => hora(c.schedule) === hora(suyos[0]!.schedule)).map((c) => c.path), [RUTA]);
});

test("primero vence lo que nadie termino y pide hasta doscientas; revisa unas pocas a la vez", async () => {
  const f = await preparar({ cuantas: 23 });
  assert.deepEqual(await f.llamar(), { status: 200, cuerpo: { ...CEROS, revisadas: 23 } });
  assert.deepEqual(f.pedidas.slice(0, 2), [["vencer_conexiones_de_red", undefined], ["llaves_de_red_por_revisar", { p_limite: 200 }]]);
  assert.equal(f.anotadas(), 23);
  assert.ok(f.juntas.maximo > 1 && f.juntas.maximo <= 5, `${f.juntas.maximo} a la vez`);
});

/** Avanza el reloj hasta que conteste, y dice cuanto tardo. */
async function hastaQueConteste<T>(reloj: ReturnType<typeof relojDeMentira>, respuesta: Promise<T>): Promise<{ contesto: T; tardo: number }> {
  let lista = false;
  void respuesta.finally(() => { lista = true; });
  for (let i = 0; i < 40; i += 1) await unRato();
  while (!lista) {
    assert.ok(reloj.ahora() < 120_000, "no contesta nunca");
    reloj.pasar(1_000);
    for (let i = 0; i < 5; i += 1) await unRato();
  }
  return { contesto: await respuesta, tardo: reloj.ahora() };
}
/** Despues de contestar falta mandar el aviso y cerrar. */
const cabe = (tardo: number, maxDuration: number | undefined) =>
  assert.ok(maxDuration !== undefined && tardo + 5_000 <= maxDuration * 1000, `${tardo} ms en una ruta de ${maxDuration} s`);

test("si Meta va lento deja de empezar y contesta antes de que Vercel la corte: lo que no alcanzo se cuenta", async (t) => {
  const reloj = relojDeMentira(t.mock);
  // Van cinco a la vez: cada respuesta tarda unos tres segundos y medio.
  const cuando: number[] = [];
  const f = await preparar({ cuantas: 60, enMeta: () => { cuando.push(reloj.ahora()); reloj.pasar(700); } });
  const { cuerpo, status } = await f.llamar();
  const revisadas = f.anotadas();
  assert.ok(revisadas > 10 && revisadas < 50, `${revisadas} revisadas`);
  assert.deepEqual({ status, cuerpo }, { status: 200, cuerpo: { ...CEROS, revisadas, pendientes: 60 - revisadas } }, "de las que se quedaron a medias no se anota nada");
  cabe(reloj.ahora(), f.ruta.maxDuration);
  assert.ok(Math.max(...cuando) < 40_000, "cumplido el tope, a Meta ya no se le pide nada mas");
  assert.ok(f.visto.leidas <= revisadas + 5, `de las que faltan no se empieza ninguna: ${f.visto.leidas} leidas y ${revisadas} revisadas`);
  assert.deepEqual([f.sentry.captureMessage.llamadas, f.sentry.captureException.llamadas], [[], []]);
});

/** No contesta, y solo la suelta su propio tope. */
const colgado: typeof fetch = (_entrada, opciones) => new Promise((_, rechazar) => {
  const { signal } = opciones!;
  if (signal!.aborted) rechazar(signal!.reason as Error);
  signal!.addEventListener("abort", () => rechazar(signal!.reason as Error), { once: true });
});

test("si Meta se queda colgado, tampoco se pasa", async (t) => {
  for (const [cuantas, hasta] of [[5, 5_000], [200, 41_000]] as const) {
    const reloj = relojDeMentira(t.mock);
    const f = await preparar({ cuantas });
    f.meta.fetch = colgado;
    const { contesto, tardo } = await hastaQueConteste(reloj, f.llamar());
    assert.deepEqual(contesto, { status: 200, cuerpo: { ...CEROS, pendientes: cuantas } });
    assert.ok(tardo <= hasta, `${cuantas} cuentas en ${tardo} ms`);
    cabe(tardo, f.ruta.maxDuration);
  }
});

test("un fallo que nadie esperaba se dice, y no se cuenta como si fuera de Meta", async () => {
  // La configuracion se pierde a media corrida: ya no se sabe con que clave maestra va cada llave.
  const f = await preparar({ cuantas: 3, alLeer: () => poner({ REDES_LLAVE_MAESTRA_ACTIVA: undefined }) });
  assert.deepEqual(await f.llamar(), { status: 500, cuerpo: { ok: false, error: "query_failed" } });
  assert.deepEqual(f.sentry.captureException.llamadas.map(([error, contexto]) => [(error as Error).name, contexto!.tags]),
    [["CofreSinConfigurar", { action: "cron_redes_revision", paso: "revisar" }]]);
});

test("si la base se queda colgada contesta con lo que haya", async (t) => {
  const reloj = relojDeMentira(t.mock);
  let anotadas = 0;
  const f = await preparar({ cuantas: 12, enLaBase: (funcion) => (funcion === "anotar_conexion_de_red" && (anotadas += 1) > 3 ? nunca() : undefined) });
  const { contesto, tardo } = await hastaQueConteste(reloj, f.llamar());
  assert.deepEqual(contesto, { status: 200, cuerpo: { ...CEROS, revisadas: 3, pendientes: 9 } });
  cabe(tardo, f.ruta.maxDuration);

  for (const colgada of ["vencer_conexiones_de_red", "llaves_de_red_por_revisar"]) {
    const otro = relojDeMentira(t.mock);
    const g = await preparar({ cuantas: 1, enLaBase: (funcion) => (funcion === colgada ? nunca() : undefined) });
    const { contesto: respuesta, tardo: cuanto } = await hastaQueConteste(otro, g.llamar());
    // Sin la lista no hay nada que contar. Lo otro es un respaldo: no detiene la revision.
    assert.equal(respuesta.status, colgada === "vencer_conexiones_de_red" ? 200 : 500, colgada);
    assert.equal(g.sentry.captureException.llamadas.length, 1, colgada);
    cabe(cuanto, g.ruta.maxDuration);
  }
});

const elDia = async (t: TestContext, cuando: number, enMeta: () => Response) => {
  t.mock.timers.enable({ apis: ["Date"], now: cuando });
  const f = await preparar({ cuantas: 1, enMeta });
  await f.llamar();
  t.mock.timers.reset();
  const [[, contexto] = []] = f.sentry.captureMessage.llamadas;
  return (contexto?.fingerprint as string[] | undefined)?.join("|");
};

test("cada dia con caidas abre su problema en Sentry; lo que no se pudo revisar va siempre al mismo", async (t) => {
  const [un, otro] = [Date.UTC(2027, 0, 5, 11), Date.UTC(2027, 0, 6, 11)];
  const seCae = () => errorDeMeta(200, { status: 403 });
  assert.equal(await elDia(t, un, seCae), "cron_redes_revision|2027-01-05");
  assert.equal(await elDia(t, otro, seCae), "cron_redes_revision|2027-01-06");
  const noSeEntiende = () => errorDeMeta(100);
  for (const cuando of [un, otro]) assert.equal(await elDia(t, cuando, noSeEntiende), "cron_redes_revision|no_pudo");
});
