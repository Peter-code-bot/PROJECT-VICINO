/**
 * POST /api/reports. Qué se puede reportar lo decide la base al guardar
 * (20261222160000): la ruta no busca antes el contenido, porque con la sesión de
 * la persona no encontraría lo que ya no ve, y traduce lo que la base contesta.
 * También, qué tope lleva aquí cada reporte.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { REPORT_TARGET_TYPES } from "@vicino/shared";
import { cargarReal } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

type Ruta = typeof import("./route");

const PERSONA = "00000000-0000-4000-8000-000000000001";
const CONTENIDO = "00000000-0000-4000-8000-000000000002";
const REPORTE = "00000000-0000-4000-8000-000000000003";

/** Los límites que usa la ruta, con la clave que gasta cada uno. */
const POR_CUENTA = `10 por hora, report:${PERSONA}`;
const POR_IP = "30 por hora, report-ip:192.0.2.1";
const URGENTE = `30 por minuto, report-urgente:${PERSONA}`;

interface Intento {
  cuerpo?: Record<string, unknown>;
  alGuardar?: RespuestaFalsa;
  agotado?: string;
}

async function reportar({ cuerpo, alGuardar, agotado }: Intento = {}) {
  const cupos: string[] = [];
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: PERSONA },
    tablas: { reports: [{ id: REPORTE }] },
    errores: alGuardar ? { reports: alGuardar } : undefined,
  });
  const { POST } = await cargarReal<Ruta>("app/api/reports/route.ts", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": {
        reportRateLimit: "10 por hora",
        reportIpRateLimit: "30 por hora",
        reportUrgenteRateLimit: "30 por minuto",
        getClientIp: () => "192.0.2.1",
        enforce: async (limite: string, clave: string) => {
          const cupo = `${limite}, ${clave}`;
          cupos.push(cupo);
          return { ok: cupo !== agotado };
        },
      },
    },
  });
  const respuesta = await POST(
    new Request("https://vicinomarket.test/api/reports", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target_type: "community_event",
        target_id: CONTENIDO,
        reason: "fraud_or_scam",
        ...cuerpo,
      }),
    }),
  );
  return { respuesta, cupos, peticiones };
}

test("cada tipo se guarda con las columnas de siempre, sin buscar antes el contenido", async () => {
  for (const target_type of REPORT_TARGET_TYPES) {
    const { respuesta, peticiones } = await reportar({ cuerpo: { target_type } });
    assert.equal(respuesta.status, 201, target_type);
    assert.deepEqual(await respuesta.json(), { ok: true, id: REPORTE });
    assert.deepEqual(peticiones.map(({ metodo, recurso, cuerpo }) => ({ metodo, recurso, cuerpo })), [
      {
        metodo: "POST",
        recurso: "reports",
        cuerpo: {
          reporter_id: PERSONA,
          target_type,
          target_id: CONTENIDO,
          reason: "fraud_or_scam",
          description: null,
        },
      },
    ]);
  }
});

test("lo que rechaza la base se contesta con su motivo", async () => {
  for (const [code, status, error] of [
    ["PT403", 403, "No puedes reportar tu propio contenido."],
    ["PT404", 404, "El contenido reportado no existe o fue eliminado."],
    ["23505", 409, "Ya reportaste este contenido. Lo revisaremos pronto."],
    ["PT429", 429, "Has enviado demasiados reportes. Espera un momento e intenta de nuevo."],
  ] as const) {
    const { respuesta } = await reportar({
      alGuardar: { status, body: { code, message: "texto de la base", details: null, hint: null } },
    });
    assert.equal(respuesta.status, status, code);
    assert.deepEqual(await respuesta.json(), { error });
  }
});

test("un reporte cualquiera gasta su cupo por hora, de la cuenta y de la IP; sin uno de los dos, 429", async () => {
  const { respuesta, cupos } = await reportar();
  assert.equal(respuesta.status, 201);
  assert.deepEqual(cupos, [POR_CUENTA, POR_IP]);

  for (const agotado of [POR_CUENTA, POR_IP]) {
    const intento = await reportar({ agotado });
    assert.equal(intento.respuesta.status, 429, agotado);
    assert.deepEqual(intento.peticiones, []);
  }
});

test("uno de seguridad infantil no lleva los topes por hora, solo el de 30 por minuto", async () => {
  const { respuesta, cupos } = await reportar({ cuerpo: { reason: "child_safety" } });
  assert.equal(respuesta.status, 201);
  assert.deepEqual(cupos, [URGENTE]);

  const enBucle = await reportar({ cuerpo: { reason: "child_safety" }, agotado: URGENTE });
  assert.equal(enBucle.respuesta.status, 429);
  assert.deepEqual(enBucle.peticiones, []);
});

test("el límite de los de seguridad infantil no guarda quién los manda", async () => {
  const creados: Array<Record<string, unknown>> = [];
  class Ratelimit {
    static slidingWindow = (cuantos: number, ventana: string) => `${cuantos} por ${ventana}`;
    static tokenBucket = (_cadaVez: number, ventana: string, cuantos: number) => `${cuantos} por ${ventana}`;
    constructor(opciones: Record<string, unknown>) {
      creados.push(opciones);
    }
  }
  const llaves = { UPSTASH_REDIS_REST_URL: "https://sintetico.invalid", UPSTASH_REDIS_REST_TOKEN: "sintetico" };
  const antes = Object.keys(llaves).map((llave) => [llave, process.env[llave]] as const);
  Object.assign(process.env, llaves);
  try {
    await cargarReal("lib/rate-limit.ts", {
      stubs: { "@upstash/ratelimit": { Ratelimit }, "@upstash/redis": { Redis: { fromEnv: () => ({}) } } },
    });
  } finally {
    for (const [llave, valor] of antes) {
      if (valor === undefined) delete process.env[llave];
      else process.env[llave] = valor;
    }
  }
  const urgente = creados.find((opciones) => opciones.prefix === "rl:report-urgente");
  assert.deepEqual([urgente?.limiter, urgente?.analytics], ["30 por 1 m", false]);
});

test("un cuerpo que no vale responde 400 sin gastar cupo ni guardar nada", async () => {
  for (const cuerpo of [{ reason: "otro_motivo" }, { target_id: "no-es-uuid" }, { description: "x".repeat(501) }]) {
    const { respuesta, cupos, peticiones } = await reportar({ cuerpo });
    assert.equal(respuesta.status, 400, JSON.stringify(cuerpo));
    assert.deepEqual([cupos, peticiones], [[], []]);
  }
});
