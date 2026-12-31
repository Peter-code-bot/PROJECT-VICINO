import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { NextRequest } from "next/server";
import { WEB, cargarReal, sentryEspia } from "../../../../lib/pruebas/cargar-real";

type Ruta = typeof import("./route");

const RUTA = "/api/cron/whatsapp-latido";
const HORA = 3_600_000;
const hace = (horas: number) => new Date(Date.now() - horas * HORA).toISOString();
const [A, B, C, D, E] = ["1", "2", "3", "4", "5"].map((n) => "00000000-0000-4000-8000-00000000000" + n) as [string, string, string, string, string];
/** Como lo llama Meta, que es lo que dicen sus avisos. */
const enMeta = (id: string) => `40000000000000${id.at(-1)}`;
/** Un numero activo y cuantas horas hace que le escribieron; null si nunca. */
const numero = (id: string, horas: number | null) => ({
  id,
  phone_number_id: enMeta(id),
  estado: "activo",
  conversaciones_whatsapp: horas === null ? [] : [{ ultimo_entrante_at: hace(horas) }],
});
/** Uno que su tienda desconecto desde «Mis redes»: sigue «activo», pero ya no recibe. */
const suelto = (id: string, horas: number | null) => ({ ...numero(id, horas), conexion: "desconectada" });
/** Uno que el equipo puso en pausa: sigue recibiendo, pero nadie lo contesta. */
const enPausa = (id: string, horas: number | null) => ({ ...numero(id, horas), estado: "pausado" });
/** Lo que la base cuenta de cada aviso, con todas sus cuentas. */
const CEROS = { duplicado: false, nuevos: 0, ecos: 0, editados: 0, eliminados: 0, estados: 0, estados_sin_mensaje: 0, sin_canal: 0, ignorados: 0, fallidos: 0 };

/** Una cuenta de Instagram o de Messenger, como `numero`. */
const cuenta = (plataforma: "instagram" | "messenger", id: string, horas: number | null) => ({
  id, plataforma, estado: "activo", conexion: "bien",
  conversaciones_meta: horas === null ? [] : [{ ultimo_entrante_at: hace(horas) }],
});
/** Lo ultimo que mando Meta de una red, y lo que la base conto: un mensaje, si no se dice otra cosa. */
const aviso = (plataforma: "instagram" | "messenger", horas: number, traia: object = { nuevos: 1 }) => ({
  plataforma, recibido_at: hace(horas), resultado: { duplicado: false, nuevos: 0, ecos: 0, estados: 0, editados: 0, eliminados: 0, sin_canal: 0, en_espera: 0, ignorados: 0, fallidos: 0, ...traia },
});

interface Opciones {
  bandera?: string;
  /** La bandeja de Instagram y Messenger, y «Mis redes». Apagadas, si no se dice. */
  bandejaMeta?: string;
  misRedes?: string;
  cuentas?: unknown[];
  avisosDeMeta?: { plataforma: string }[];
  secreto?: string | null;
  /** Los numeros que hay, cada uno con su conversacion mas reciente. */
  canales?: unknown[];
  /** Cuando llego lo ultimo de Meta; null si no hay nada guardado. */
  ultimoAviso?: string | null;
  /** Lo que la base conto de ese aviso: un mensaje de un numero conectado, si no se dice otra cosa. */
  traia?: object | null;
  /** De que numeros era, si ya se vacio. Entero no trae esta lista. */
  numeros?: string[];
  /** Tabla cuya consulta falla. */
  falla?: string;
}

async function cargar(o: Opciones = {}) {
  process.env.NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP = o.bandera ?? "1";
  process.env.NEXT_PUBLIC_VICINO_BANDEJA_META = o.bandejaMeta ?? "0";
  process.env.NEXT_PUBLIC_VICINO_CONECTAR_REDES = o.misRedes ?? "0";
  if (o.secreto === null) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = o.secreto ?? "secreto-de-prueba";

  const ultimoAviso = o.ultimoAviso === undefined ? hace(1) : o.ultimoAviso;
  const filas: Record<string, unknown[]> = {
    canales_whatsapp: o.canales ?? [],
    eventos_webhook_whatsapp: ultimoAviso
      ? [{ recibido_at: ultimoAviso, resultado: o.traia === null ? null : { ...CEROS, ...(o.traia ?? { nuevos: 1 }) }, phone_number_ids: o.numeros ?? null }]
      : [],
    canales_meta: o.cuentas ?? [],
    eventos_webhook_meta: o.avisosDeMeta ?? [],
  };
  const pasos: unknown[][] = [];
  const sentry = sentryEspia();
  // Apunta cada paso de cada consulta; al esperarla devuelve lo que diga la prueba.
  const consulta = (tabla: string): object => {
    let deEsaRed: (fila: unknown) => boolean = () => true;
    const cadena: object = new Proxy({}, {
      get: (_, paso) =>
        paso === "then"
          ? (listo: (r: unknown) => void) =>
              listo(o.falla === tabla ? { data: null, error: { code: "57P01", message: "caida" } } : { data: filas[tabla]?.filter(deEsaRed), error: null })
          : (...args: unknown[]) => {
              pasos.push([tabla, paso, ...args]);
              if (paso === "eq" && args[0] === "plataforma") deEsaRed = (fila) => (fila as { plataforma: string }).plataforma === args[1];
              return cadena;
            },
    });
    return cadena;
  };
  const ruta = await cargarReal<Ruta>("app/api/cron/whatsapp-latido/route.ts", {
    stubs: {
      "@/lib/supabase/admin": { createAdminClient: () => ({ from: (tabla: string) => { pasos.push([tabla, "from"]); return consulta(tabla); } }) },
      "@sentry/nextjs": sentry,
    },
  });
  const llamar = async (cabecera = "Bearer secreto-de-prueba") => {
    const r = await ruta.GET(new NextRequest(`https://vicino.example${RUTA}`, { headers: { authorization: cabecera } }));
    return { status: r.status, cuerpo: await r.json() };
  };
  /** Lo que se mando a Sentry: nivel, huella y datos. */
  const avisos = () => sentry.captureMessage.llamadas.map(([titulo, contexto]) => ({
    titulo: String(titulo), nivel: contexto?.level, huella: contexto?.fingerprint as string[], extra: contexto?.extra,
  }));
  return { llamar, pasos, sentry, avisos };
}

test("solo con el secreto del cron: sin configurar 500, con otra cabecera 401, y no lee nada", async () => {
  const sinSecreto = await cargar({ secreto: null });
  assert.equal((await sinSecreto.llamar()).status, 500);
  const otro = await cargar();
  assert.equal((await otro.llamar("Bearer otro-secreto-igual")).status, 401);
  assert.equal((await otro.llamar("")).status, 401);
  assert.deepEqual([...sinSecreto.pasos, ...otro.pasos], []);
});

test("con la bandeja apagada no hay nada que vigilar", async () => {
  const f = await cargar({ bandera: "0" });
  assert.deepEqual(await f.llamar(), { status: 200, cuerpo: { ok: true, omitido: "bandeja_apagada" } });
  assert.deepEqual(f.pasos, []);
});

test("si Meta deja de mandar es un error, y uno solo aunque haya varios numeros", async () => {
  for (const horas of [24.1, 72.9]) {
    const f = await cargar({ canales: [numero(A, horas), numero(B, horas)], ultimoAviso: hace(horas) });
    assert.deepEqual(await f.llamar(), { status: 200, cuerpo: { ok: true, activos: 2, callados: 2, sinAvisos: true } });
    const [aviso, ...mas] = f.avisos();
    assert.equal(mas.length, 0);
    assert.equal(aviso?.nivel, "error");
    assert.match(aviso?.titulo ?? "", /24 horas/);
  }
});

test("lo que lleva mas de tres dias callado, o nunca recibio nada, no avisa cada dia", async () => {
  for (const horas of [73.1, null]) {
    const f = await cargar({ canales: [numero(A, horas), numero(B, null)], ultimoAviso: horas === null ? null : hace(horas) });
    assert.deepEqual(await f.llamar(), { status: 200, cuerpo: { ok: true, activos: 2, callados: 0, sinAvisos: false } });
    assert.deepEqual(f.avisos(), []);
  }
});

test("cada caida abre su problema: si nadie cerro la anterior, la nueva no se esconde en ella", async () => {
  const huella = async (ultimoAviso: string) => {
    const f = await cargar({ canales: [numero(A, 30)], ultimoAviso });
    await f.llamar();
    return f.avisos()[0]?.huella.join("|");
  };
  const caida = hace(30);
  assert.equal(await huella(caida), `cron_whatsapp_latido|${caida}`, "nada que cambie de una corrida a otra");
  assert.notEqual(await huella(caida), await huella(hace(60)));
});

test("un numero que se calla mientras otros reciben es una advertencia por numero, sin telefonos", async () => {
  const f = await cargar({ canales: [numero(A, 24.1), numero(B, 23.9), numero(C, 72.9), numero(D, 73.1), numero(E, null)] });
  assert.deepEqual(await f.llamar(), { status: 200, cuerpo: { ok: true, activos: 5, callados: 2, sinAvisos: false } });
  assert.deepEqual(f.avisos().map((a) => [a.nivel, a.extra, a.huella.at(-1)]), [
    ["warning", { canal: A }, A],
    ["warning", { canal: C }, C],
  ]);
});

test("el que su tienda desconecto no cuenta ni avisa: que se calle no es una caida", async () => {
  for (const [caso, canales, ultimoAviso, activos] of [
    ["otro sigue recibiendo", [suelto(A, 30), { ...numero(B, 1), conexion: "bien" }], hace(1), 1],
    ["era el unico", [suelto(A, 30)], hace(30), 0],
    ["era el unico al que le escribian: lo ultimo que mando Meta era suyo", [suelto(A, 30), numero(B, null)], hace(30), 1],
    ["el otro ya llevaba un mes callado", [suelto(A, 30), numero(B, 30 * 24)], hace(30), 1],
  ] as const) {
    const f = await cargar({ canales: [...canales], ultimoAviso });
    assert.deepEqual(await f.llamar(), { status: 200, cuerpo: { ok: true, activos, callados: 0, sinAvisos: false } }, caso);
    assert.deepEqual(f.avisos(), [], caso);
  }
});

test("aunque una tienda haya desconectado el suyo, si se callan los demas se avisa", async () => {
  const f = await cargar({ canales: [suelto(A, 31), { ...numero(B, 30), conexion: "bien" }], ultimoAviso: hace(30) });
  assert.deepEqual(await f.llamar(), { status: 200, cuerpo: { ok: true, activos: 1, callados: 1, sinAvisos: true } });
  assert.deepEqual(f.avisos().map(({ nivel }) => nivel), ["error"]);
  // Si lo ultimo era del desconectado no se sabe si Meta se cayo, pero el otro si se acaba de callar.
  for (const ultimoAviso of [hace(1), hace(26)]) {
    const soloUno = await cargar({ canales: [suelto(A, 26), numero(B, 30)], ultimoAviso });
    await soloUno.llamar();
    assert.deepEqual(soloUno.avisos().map(({ nivel, extra }) => [nivel, extra]), [["warning", { canal: B }]]);
  }
});

test("si lo ultimo que mando Meta era de uno que ya no recibe, no es una caida: los demas se miran uno por uno", async () => {
  // Desde 20261231000600 lo que le llega a un desconectado ya no mueve su conversacion: aqui, la de hace diez dias.
  for (const [traia, elOtro, activos] of [
    [{ sin_canal: 1 }, suelto(A, 240), 1],
    // Su tienda lo quito desde su telefono.
    [{ desconectados: 1 }, { ...numero(A, 240), conexion: "reconectar" }, 2],
  ] as const) {
    for (const [horas, avisos] of [[30, [["warning", { canal: B }]]], [96, []]] as const) {
      const f = await cargar({ canales: [elOtro, numero(B, horas)], ultimoAviso: hace(26), traia });
      assert.deepEqual(await f.llamar(), { status: 200, cuerpo: { ok: true, activos, callados: avisos.length, sinAvisos: false } }, JSON.stringify([traia, horas]));
      assert.deepEqual(f.avisos().map(({ nivel, extra }) => [nivel, extra]), avisos);
    }
  }
  // Si era de uno conectado, o no se sabe, si es una caida.
  for (const traia of [{ nuevos: 1 }, { estados: 1 }, null]) {
    const f = await cargar({ canales: [suelto(A, 240), numero(B, 30)], ultimoAviso: hace(26), traia });
    await f.llamar();
    assert.deepEqual(f.avisos().map(({ nivel }) => nivel), ["error"], JSON.stringify(traia));
  }
});

test("si lo ultimo era de uno que ya se quito, tampoco es una caida: los demas se miran uno por uno", async () => {
  // A ya no esta en la lista. Lo que conto su aviso no cambia al vaciarlo.
  for (const [horas, avisos] of [[30, [["warning", { canal: B }]]], [240, []], [null, []]] as const) {
    const f = await cargar({ canales: [numero(B, horas)], ultimoAviso: hace(26), numeros: [enMeta(A)] });
    assert.deepEqual(await f.llamar(), { status: 200, cuerpo: { ok: true, activos: 1, callados: avisos.length, sinAvisos: false } }, String(horas));
    assert.deepEqual(f.avisos().map(({ nivel, extra }) => [nivel, extra]), avisos);
  }
  // Tambien se vacia el aviso de un mensaje que se borro. Si alguno de sus numeros sigue, o no dice de cual era, si es una caida.
  for (const [caso, canales, numeros] of [
    ["sigue", [numero(B, 240)], [enMeta(B)]],
    ["sigue, en pausa", [enPausa(A, 26), numero(B, 240)], [enMeta(A)]],
    ["sigue uno de los dos", [numero(B, 240)], [enMeta(A), enMeta(B)]],
    ["no dice de cual", [numero(B, 240)], []],
  ] as const) {
    const f = await cargar({ canales: [...canales], ultimoAviso: hace(26), numeros: [...numeros] });
    assert.deepEqual(await f.llamar(), { status: 200, cuerpo: { ok: true, activos: 1, callados: 0, sinAvisos: true } }, caso);
    assert.deepEqual(f.avisos().map(({ nivel }) => nivel), ["error"], caso);
  }
});

test("el que esta en pausa no cuenta ni avisa; si ademas su tienda lo desconecto, lo ultimo que recibio no es una caida", async () => {
  for (const [caso, canales, activos, numeros] of [
    ["solo en pausa", [enPausa(A, 30)], 0, undefined],
    ["en pausa y desconectado", [{ ...suelto(A, 30), estado: "pausado" }, numero(B, 240)], 1, undefined],
    // Alguien pidio en Meta que se borre lo suyo: se le quita todo, pero en pausa no se va.
    ["en pausa, desconectado y ya vacio", [{ ...suelto(A, null), estado: "pausado" }, numero(B, 240)], 1, [enMeta(A)]],
  ] as const) {
    const f = await cargar({ canales: [...canales], ultimoAviso: hace(30), numeros: numeros && [...numeros] });
    assert.deepEqual(await f.llamar(), { status: 200, cuerpo: { ok: true, activos, callados: 0, sinAvisos: false } }, caso);
    assert.deepEqual(f.avisos(), [], caso);
  }
});

test("si todos recibieron algo, o no hay ninguno activo, no avisa", async () => {
  for (const opciones of [{ canales: [numero(A, 1)] }, { canales: [], ultimoAviso: hace(30) }]) {
    const f = await cargar(opciones);
    assert.equal((await f.llamar()).status, 200);
    assert.deepEqual(f.avisos(), []);
  }
});

test("mira los que llevan mas de un dia conectados, lo ultimo que recibio cada uno y lo ultimo que mando Meta", async () => {
  const f = await cargar();
  const antes = Date.now();
  await f.llamar();
  const despues = Date.now();
  const paso = (tabla: string, nombre: string) => f.pasos.filter((p) => p[0] === tabla && p[1] === nombre).map((p) => p.slice(2));
  assert.deepEqual(paso("canales_whatsapp", "eq"), [], "sin los que estan en pausa, uno de ellos pareceria quitado");
  assert.match(String(paso("canales_whatsapp", "select")[0]?.[0]), /^\*, /, "`conexion` puede no estar: pedida por su nombre, fallaria todo");
  const [conectado] = paso("canales_whatsapp", "lt");
  assert.equal(conectado?.[0], "created_at");
  const dia = Date.parse(String(conectado?.[1])) + 24 * HORA;
  assert.ok(dia >= antes && dia <= despues, String(conectado?.[1]));
  // Sin nullsFirst: false, una conversacion sin mensajes del cliente saldria la primera.
  const referencedTable = "conversaciones_whatsapp";
  assert.deepEqual(paso("canales_whatsapp", "order"), [["ultimo_entrante_at", { referencedTable, ascending: false, nullsFirst: false }]]);
  assert.deepEqual(paso("canales_whatsapp", "limit"), [[1, { referencedTable }]]);
  assert.deepEqual(paso("eventos_webhook_whatsapp", "select"), [["recibido_at, resultado, cuerpo->phone_number_ids"]]);
  assert.deepEqual(paso("eventos_webhook_whatsapp", "order"), [["recibido_at", { ascending: false }]]);
  assert.deepEqual(paso("eventos_webhook_whatsapp", "limit"), [[1]]);
});

test("si la base falla responde 500 y va a Sentry: no poder mirar no es que todo este bien", async () => {
  for (const falla of ["canales_whatsapp", "eventos_webhook_whatsapp"]) {
    const f = await cargar({ canales: [numero(A, 30)], ultimoAviso: hace(30), falla });
    assert.equal((await f.llamar()).status, 500);
    assert.equal((f.sentry.captureException.llamadas[0]?.[0] as { code?: string }).code, "57P01");
    assert.deepEqual(f.avisos(), []);
  }
});

/** «Mis redes» y su bandeja, encendidas. */
const CON_REDES = { bandejaMeta: "1", misRedes: "1" };
const EN_ORDEN = { activos: 0, callados: 0, sinAvisos: false };

test("con «Mis redes» o su bandeja apagada, Instagram y Messenger ni se consultan", async () => {
  for (const apagada of [{}, { bandejaMeta: "1" }, { misRedes: "1" }]) {
    const f = await cargar({ ...apagada, cuentas: [cuenta("instagram", A, 30)], avisosDeMeta: [aviso("instagram", 30)] });
    assert.deepEqual(await f.llamar(), { status: 200, cuerpo: { ok: true, ...EN_ORDEN } });
    assert.deepEqual(f.avisos(), []);
    assert.deepEqual(f.pasos.filter(([tabla]) => String(tabla).endsWith("_meta")), []);
  }
});

test("Instagram y Messenger se vigilan cada uno por su lado, y tambien sin la bandeja de WhatsApp", async () => {
  const f = await cargar({
    ...CON_REDES, bandera: "0",
    cuentas: [cuenta("instagram", A, 30), cuenta("instagram", B, 240), cuenta("messenger", C, 1)],
    avisosDeMeta: [aviso("instagram", 30), aviso("messenger", 1)],
  });
  assert.deepEqual(await f.llamar(), {
    status: 200, cuerpo: { ok: true, instagram: { activos: 2, callados: 1, sinAvisos: true }, messenger: { activos: 1, callados: 0, sinAvisos: false } },
  });
  assert.deepEqual(f.avisos().map(({ titulo, nivel }) => [titulo, nivel]), [["Instagram: Meta lleva 24 horas sin mandar nada", "error"]]);
  assert.deepEqual(f.pasos.filter(([tabla]) => String(tabla).endsWith("_whatsapp")), []);
});

test("una cuenta que se calla mientras Meta manda es una advertencia, sin decir de quien es", async () => {
  const f = await cargar({
    ...CON_REDES,
    cuentas: [cuenta("messenger", A, 30), cuenta("messenger", B, 1), cuenta("messenger", C, 73.1), cuenta("messenger", D, null)],
    avisosDeMeta: [aviso("messenger", 1)],
  });
  await f.llamar();
  assert.deepEqual(f.avisos().map(({ titulo, nivel, extra }) => [titulo, nivel, extra]),
    [["Messenger: una cuenta activa lleva 24 horas sin recibir mensajes", "warning", { canal: A }]]);
});

test("en Instagram y Messenger tampoco cuenta la desconectada, la pausada, ni lo que era de una que ya no esta", async () => {
  const suelta = { ...cuenta("instagram", A, 26), conexion: "desconectada" };
  for (const [caso, cuentas, ultimo, nivelesQueSalen] of [
    ["era de la desconectada", [suelta, cuenta("instagram", B, 240)], aviso("instagram", 26), []],
    ["lo de la desconectada ya no mueve su conversacion", [{ ...suelta, conversaciones_meta: [] }, cuenta("instagram", B, 30)], aviso("instagram", 26, { sin_canal: 1 }), ["warning"]],
    // El aviso no dice de cual era: sin ninguna que se acabe de callar, era de una que su tienda quito.
    ["era de una que ya se quito", [cuenta("instagram", B, 240)], aviso("instagram", 26), []],
    ["era de una que ya se quito, y era su visto", [cuenta("instagram", B, null)], aviso("instagram", 26, { estados: 1 }), []],
    ["en pausa", [{ ...cuenta("instagram", A, 30), estado: "pausado" }], aviso("instagram", 30), []],
    ["en pausa la ultima que recibio, y hay otra activa", [{ ...cuenta("instagram", A, 26), estado: "pausado" }, cuenta("instagram", B, 240)], aviso("instagram", 26), ["error"]],
    ["no hay nada guardado", [cuenta("instagram", B, 240)], null, []],
  ] as const) {
    const f = await cargar({ ...CON_REDES, cuentas: [...cuentas], avisosDeMeta: ultimo ? [ultimo] : [] });
    assert.equal((await f.llamar()).status, 200, caso);
    assert.deepEqual(f.avisos().map(({ nivel }) => nivel), nivelesQueSalen, caso);
  }
});

test("si no se puede leer una red responde 500, y lo de WhatsApp se avisa igual", async () => {
  for (const falla of ["canales_meta", "eventos_webhook_meta"]) {
    const f = await cargar({ ...CON_REDES, canales: [numero(A, 30)], ultimoAviso: hace(30), falla });
    assert.equal((await f.llamar()).status, 500);
    assert.ok(f.sentry.captureException.llamadas.length > 0);
    assert.deepEqual(f.avisos().map(({ titulo }) => titulo), ["WhatsApp: Meta lleva 24 horas sin mandar nada"]);
  }
});

test("de cada red se pide lo mismo que de WhatsApp: las que llevan mas de un dia y lo ultimo que mando Meta", async () => {
  const f = await cargar(CON_REDES);
  await f.llamar();
  const paso = (tabla: string, nombre: string) => f.pasos.filter((p) => p[0] === tabla && p[1] === nombre).map((p) => p.slice(2));
  const referencedTable = "conversaciones_meta";
  assert.deepEqual(paso("canales_meta", "eq"), [["plataforma", "instagram"], ["plataforma", "messenger"]]);
  assert.deepEqual(paso("canales_meta", "lt").map(([columna]) => columna), ["created_at", "created_at"]);
  assert.deepEqual(paso("canales_meta", "order")[0], ["ultimo_entrante_at", { referencedTable, ascending: false, nullsFirst: false }]);
  assert.deepEqual(paso("canales_meta", "limit")[0], [1, { referencedTable }]);
  assert.deepEqual(paso("eventos_webhook_meta", "eq"), [["plataforma", "instagram"], ["plataforma", "messenger"]]);
  assert.deepEqual(paso("eventos_webhook_meta", "order")[0], ["recibido_at", { ascending: false }]);
  assert.deepEqual(paso("eventos_webhook_meta", "limit")[0], [1]);
});

test("Vercel la llama una vez al dia (su plan gratuito no admite mas)", () => {
  const { crons } = JSON.parse(readFileSync(path.join(WEB, "vercel.json"), "utf8")) as { crons: { path: string; schedule: string }[] };
  assert.match(crons.find((c) => c.path === RUTA)?.schedule ?? "", /^\d+ \d+ \* \* \*$/);
});
