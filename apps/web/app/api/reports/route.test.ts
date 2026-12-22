/**
 * POST /api/reports con un evento de comunidad: lo que se puede reportar es lo
 * que la persona ve, y eso lo dice detalle_evento con su propia sesion. Tambien
 * a que reportes se les pone tope aqui, y como contesta la ruta lo que rechaza
 * la base (20261222013000).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

type Ruta = typeof import("./route");

const PERSONA = "00000000-0000-4000-8000-000000000001";
const EVENTO = "00000000-0000-4000-8000-000000000002";
const REPORTE = "00000000-0000-4000-8000-000000000003";

const LO_VE: RespuestaFalsa = { status: 200, body: [{ id: EVENTO }] };

/** Lo que contesta PostgREST cuando la base corta con ese codigo. */
const rechazo = (code: string, status: number): RespuestaFalsa => ({
  status,
  body: { code, message: "texto de la base", details: null, hint: null },
});

interface Intento {
  detalle?: RespuestaFalsa;
  alGuardar?: RespuestaFalsa;
  cuerpo?: Record<string, unknown>;
  /** false: ya no le quedan reportes esta hora. */
  conCupo?: boolean;
}

async function reportarEvento({ detalle = LO_VE, alGuardar, cuerpo, conCupo = true }: Intento = {}) {
  const cupos: string[] = [];
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: PERSONA },
    tablas: { reports: [{ id: REPORTE }] },
    errores: alGuardar ? { reports: alGuardar } : undefined,
    rpc: { detalle_evento: () => detalle },
  });
  const { POST } = await cargarReal<Ruta>("app/api/reports/route.ts", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": {
        reportRateLimit: null,
        reportIpRateLimit: null,
        getClientIp: () => "192.0.2.1",
        enforce: async (_limite: unknown, clave: string) => {
          cupos.push(clave);
          return { ok: conCupo };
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
        target_id: EVENTO,
        reason: "fraud_or_scam",
        ...cuerpo,
      }),
    }),
  );
  return {
    respuesta,
    cupos,
    lecturas: peticiones.filter(({ recurso }) => recurso === "rpc/detalle_evento"),
    guardados: peticiones.filter(({ recurso }) => recurso === "reports"),
  };
}

test("un evento que la persona ve se reporta con las columnas de siempre", async () => {
  const { respuesta, lecturas, guardados } = await reportarEvento();
  assert.equal(respuesta.status, 201);
  assert.deepEqual(await respuesta.json(), { ok: true, id: REPORTE });
  assert.deepEqual(lecturas.map(({ cuerpo }) => cuerpo), [{ p_event_id: EVENTO }]);
  assert.deepEqual(guardados.map(({ cuerpo }) => cuerpo), [
    {
      reporter_id: PERSONA,
      target_type: "community_event",
      target_id: EVENTO,
      reason: "fraud_or_scam",
      description: null,
    },
  ]);
});

test("un evento que no ve, o que ya no existe, responde 404 y no guarda nada", async () => {
  const { respuesta, guardados } = await reportarEvento({ detalle: { status: 200, body: [] } });
  assert.equal(respuesta.status, 404);
  assert.deepEqual(guardados, []);
});

test("sin cupo, un reporte cualquiera responde 429 y no guarda nada", async () => {
  const { respuesta, cupos, guardados } = await reportarEvento({ conCupo: false });
  assert.equal(respuesta.status, 429);
  assert.deepEqual(cupos, [`report:${PERSONA}`, "report-ip:192.0.2.1"]);
  assert.deepEqual(guardados, []);
});

test("uno de seguridad infantil se guarda aunque no quede cupo, y no lo gasta", async () => {
  const { respuesta, cupos, guardados } = await reportarEvento({
    conCupo: false,
    cuerpo: { reason: "child_safety" },
  });
  assert.equal(respuesta.status, 201);
  assert.deepEqual(cupos, []);
  assert.equal(guardados.length, 1);
});

test("un cuerpo que no vale responde 400 sin gastar cupo ni leer nada", async () => {
  for (const cuerpo of [{ reason: "otro_motivo" }, { target_id: "no-es-uuid" }, { description: "x".repeat(501) }]) {
    const { respuesta, cupos, lecturas, guardados } = await reportarEvento({ cuerpo });
    assert.equal(respuesta.status, 400, JSON.stringify(cuerpo));
    assert.deepEqual([cupos, lecturas, guardados], [[], [], []]);
  }
});

test("lo que rechaza la base se contesta con su motivo", async () => {
  for (const [codigo, status, error] of [
    ["PT403", 403, "No puedes reportar tu propio contenido."],
    ["PT404", 404, "El contenido reportado no existe o fue eliminado."],
    ["23505", 409, "Ya reportaste este contenido. Lo revisaremos pronto."],
    ["PT429", 429, "Has enviado demasiados reportes. Espera un momento e intenta de nuevo."],
  ] as const) {
    const { respuesta } = await reportarEvento({ alGuardar: rechazo(codigo, status) });
    assert.equal(respuesta.status, status, codigo);
    assert.deepEqual(await respuesta.json(), { error });
  }
});

test("si la lectura falla decide la base: el reporte se intenta guardar", async () => {
  const { respuesta, guardados } = await reportarEvento({ detalle: rechazo("XX000", 500) });
  assert.equal(respuesta.status, 201);
  assert.equal(guardados.length, 1);
});
