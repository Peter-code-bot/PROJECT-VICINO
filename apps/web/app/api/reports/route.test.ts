/**
 * POST /api/reports con un evento de comunidad: lo que se puede reportar es lo
 * que la persona ve, y eso lo dice detalle_evento con su propia sesion. Y lo que
 * contesta la ruta cuando la base dice que esa cuenta ya reporto demasiado.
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

async function reportarEvento(detalle: RespuestaFalsa, alGuardar?: RespuestaFalsa) {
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
        enforce: async () => ({ ok: true }),
      },
    },
  });
  const respuesta = await POST(
    new Request("https://vicinomarket.test/api/reports", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target_type: "community_event", target_id: EVENTO, reason: "fraud_or_scam" }),
    }),
  );
  return {
    respuesta,
    lecturas: peticiones.filter(({ recurso }) => recurso === "rpc/detalle_evento"),
    guardados: peticiones.filter(({ recurso }) => recurso === "reports"),
  };
}

test("un evento que la persona ve se reporta con las columnas de siempre", async () => {
  const { respuesta, lecturas, guardados } = await reportarEvento(LO_VE);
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
  const { respuesta, guardados } = await reportarEvento({ status: 200, body: [] });
  assert.equal(respuesta.status, 404);
  assert.deepEqual(guardados, []);
});

test("si la base dice que ya van demasiados, responde 429 y lo explica", async () => {
  const { respuesta } = await reportarEvento(LO_VE, {
    status: 429,
    body: { code: "PT429", message: "texto de la base", details: null, hint: null },
  });
  assert.equal(respuesta.status, 429);
  assert.deepEqual(await respuesta.json(), {
    error: "Has enviado demasiados reportes. Espera un momento e intenta de nuevo.",
  });
});

test("si la lectura falla decide la base: el reporte se intenta guardar", async () => {
  const { respuesta, guardados } = await reportarEvento({ status: 500, body: { code: "XX000", message: "fallo" } });
  assert.equal(respuesta.status, 201);
  assert.equal(guardados.length, 1);
});
