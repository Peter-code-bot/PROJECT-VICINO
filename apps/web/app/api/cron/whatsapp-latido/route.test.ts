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
const callado = (id: string) => ({ id, conversaciones_whatsapp: [] });
const CALLADO = callado("11111111-1111-4111-8111-111111111111");
const OTRO_CALLADO = callado("33333333-3333-4333-8333-333333333333");
const VIVO = { id: "22222222-2222-4222-8222-222222222222", conversaciones_whatsapp: [{ id: "c1" }] };

interface Opciones {
  bandera?: string;
  secreto?: string | null;
  /** Numeros activos, con sus conversaciones de las ultimas 24 horas. */
  canales?: unknown[];
  /** Cuando llego lo ultimo de Meta; null si no hay nada guardado. */
  ultimoAviso?: string | null;
  /** Tabla cuya consulta falla. */
  falla?: string;
}

async function cargar(o: Opciones = {}) {
  process.env.NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP = o.bandera ?? "1";
  if (o.secreto === null) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = o.secreto ?? "secreto-de-prueba";

  const ultimoAviso = o.ultimoAviso === undefined ? hace(1) : o.ultimoAviso;
  const filas: Record<string, unknown[]> = {
    canales_whatsapp: o.canales ?? [],
    eventos_webhook_whatsapp: ultimoAviso ? [{ recibido_at: ultimoAviso }] : [],
  };
  const pasos: unknown[][] = [];
  const sentry = sentryEspia();
  // Apunta cada paso de cada consulta; al esperarla devuelve lo que diga la prueba.
  const consulta = (tabla: string): object => {
    const cadena: object = new Proxy({}, {
      get: (_, paso) =>
        paso === "then"
          ? (listo: (r: unknown) => void) =>
              listo(o.falla === tabla ? { data: null, error: { code: "57P01", message: "caida" } } : { data: filas[tabla], error: null })
          : (...args: unknown[]) => {
              pasos.push([tabla, paso, ...args]);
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

test("si Meta lleva 24 horas sin mandar nada es un error, y uno solo aunque haya varios numeros", async () => {
  for (const ultimoAviso of [hace(25), null]) {
    const f = await cargar({ canales: [CALLADO, OTRO_CALLADO], ultimoAviso });
    assert.deepEqual(await f.llamar(), { status: 200, cuerpo: { ok: true, activos: 2, callados: 2, sinAvisos: true } });
    const [aviso, ...mas] = f.avisos();
    assert.equal(mas.length, 0);
    assert.equal(aviso?.nivel, "error");
    assert.match(aviso?.titulo ?? "", /24 horas/);
  }
});

test("cada caida abre su problema: si nadie cerro la anterior, la nueva no se esconde en ella", async () => {
  const huella = async (ultimoAviso: string | null) => {
    const f = await cargar({ canales: [CALLADO], ultimoAviso });
    await f.llamar();
    return f.avisos()[0]?.huella.join("|");
  };
  const caida = hace(30);
  assert.equal(await huella(caida), await huella(caida), "la misma caida, al dia siguiente, no abre otro");
  assert.notEqual(await huella(caida), await huella(hace(200)));
  assert.notEqual(await huella(caida), await huella(null));
});

test("un numero callado mientras otros reciben es una advertencia por numero, sin telefonos", async () => {
  const f = await cargar({ canales: [CALLADO, VIVO, OTRO_CALLADO] });
  assert.deepEqual(await f.llamar(), { status: 200, cuerpo: { ok: true, activos: 3, callados: 2, sinAvisos: false } });
  assert.deepEqual(f.avisos().map((a) => [a.nivel, a.extra, a.huella.at(-1)]), [
    ["warning", { canal: CALLADO.id }, CALLADO.id],
    ["warning", { canal: OTRO_CALLADO.id }, OTRO_CALLADO.id],
  ]);
});

test("si todos recibieron algo, o no hay ninguno activo, no avisa", async () => {
  for (const opciones of [{ canales: [VIVO] }, { canales: [], ultimoAviso: null }]) {
    const f = await cargar(opciones);
    assert.equal((await f.llamar()).status, 200);
    assert.deepEqual(f.avisos(), []);
  }
});

test("mira los activos con mas de un dia conectados, sus mensajes de las ultimas 24 horas y lo ultimo que mando Meta", async () => {
  const f = await cargar();
  const antes = Date.now();
  await f.llamar();
  const despues = Date.now();
  const paso = (tabla: string, nombre: string) => f.pasos.filter((p) => p[0] === tabla && p[1] === nombre).map((p) => p.slice(2));
  assert.deepEqual(paso("canales_whatsapp", "eq"), [["estado", "activo"]]);
  const [conectado] = paso("canales_whatsapp", "lt");
  const [recibido] = paso("canales_whatsapp", "gte");
  assert.equal(conectado?.[0], "created_at");
  assert.equal(recibido?.[0], "conversaciones_whatsapp.ultimo_entrante_at");
  for (const corte of [conectado?.[1], recibido?.[1]]) {
    const dia = Date.parse(String(corte)) + 24 * HORA;
    assert.ok(dia >= antes && dia <= despues, String(corte));
  }
  assert.deepEqual(paso("canales_whatsapp", "limit"), [[1, { referencedTable: "conversaciones_whatsapp" }]]);
  assert.deepEqual(paso("eventos_webhook_whatsapp", "order"), [["recibido_at", { ascending: false }]]);
  assert.deepEqual(paso("eventos_webhook_whatsapp", "limit"), [[1]]);
});

test("si la base falla responde 500 y va a Sentry: no poder mirar no es que todo este bien", async () => {
  for (const falla of ["canales_whatsapp", "eventos_webhook_whatsapp"]) {
    const f = await cargar({ canales: [CALLADO], falla });
    assert.equal((await f.llamar()).status, 500);
    assert.equal((f.sentry.captureException.llamadas[0]?.[0] as { code?: string }).code, "57P01");
    assert.deepEqual(f.avisos(), []);
  }
});

test("Vercel la llama una vez al dia (su plan gratuito no admite mas)", () => {
  const { crons } = JSON.parse(readFileSync(path.join(WEB, "vercel.json"), "utf8")) as { crons: { path: string; schedule: string }[] };
  assert.match(crons.find((c) => c.path === RUTA)?.schedule ?? "", /^\d+ \d+ \* \* \*$/);
});
