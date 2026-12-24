/**
 * Fundar con un creation_id que la base ya guardo con otros datos. Con varios
 * envios cortados solo ella sabe cual quedo: la accion lo lee y lo devuelve.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { COMMUNITY_CATEGORIES } from "@vicino/shared";
import { creacionYaGuardada } from "../../../lib/comunidades/errores";
import { cargarReal } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

type Acciones = typeof import("./actions");

const CREACION = "00000000-0000-4000-8000-000000000001";
const DATOS = {
  nombre: "Vecinos Torre B",
  categoria_id: COMMUNITY_CATEGORIES[0].id,
  creation_id: CREACION,
  lat: 19.04,
  lng: -98.2,
  es_privada: true,
};

const rechazo = (code: string, message: string): RespuestaFalsa => ({
  status: code === "42501" ? 403 : 400,
  body: { code, message, details: null, hint: null },
});

/** Lo que contesta fundar_comunidad_v2 si ese id ya existe con otros datos. */
const YA_GUARDADA = rechazo("42501", "Esta creacion ya no se puede repetir.");

async function fundar(respuesta: RespuestaFalsa, detalle: RespuestaFalsa) {
  const supabase = crearSupabaseFalso({
    usuario: { id: "u1" },
    rpc: { fundar_comunidad_v2: () => respuesta, detalle_comunidad: () => detalle },
  });
  const { fundarComunidad } = await cargarReal<Acciones>("app/(marketplace)/comunidades/actions.ts", {
    stubs: {
      "@sentry/nextjs": { captureException: () => undefined },
      "next/headers": { headers: async () => new Headers() },
      "@/lib/supabase/server": { createClient: async () => supabase.cliente },
      "@/lib/rate-limit": {
        enforce: async () => ({ ok: true }),
        getClientIp: () => "192.0.2.1",
        readHeavyRateLimit: null,
        writeRateLimit: null,
      },
      "@/lib/revalidate-session": { revalidatePath: async () => undefined },
    },
  });
  const resultado = await fundarComunidad(DATOS);
  if ("data" in resultado) assert.fail("no se fundo");
  const leidas = supabase.peticiones.filter((p) => p.recurso === "rpc/detalle_comunidad").map((p) => p.cuerpo);
  return { resultado, leidas };
}

for (const quedoPrivada of [false, true]) {
  test(`si ya se habia guardado, contesta tambien como quedo: ${quedoPrivada ? "privada" : "publica"}`, async () => {
    const { resultado, leidas } = await fundar(YA_GUARDADA, {
      status: 200,
      body: [{ id: CREACION, es_privada: quedoPrivada }],
    });
    assert.ok(creacionYaGuardada(resultado.error), resultado.error);
    assert.equal(resultado.quedoPrivada, quedoPrivada);
    assert.deepEqual(leidas, [{ p_community_id: CREACION }]);
  });
}

for (const [caso, detalle] of [
  ["la lectura falla", { status: 503, body: { code: "PGRST000", message: "sin base", details: null, hint: null } }],
  ["la base no la devuelve", { status: 200, body: [] }],
] as Array<[string, RespuestaFalsa]>) {
  test(`si ${caso}, el motivo llega igual y no se inventa como quedo`, async () => {
    const { resultado } = await fundar(YA_GUARDADA, detalle);
    assert.ok(creacionYaGuardada(resultado.error), resultado.error);
    assert.equal(resultado.quedoPrivada, undefined);
  });
}

test("con otro rechazo no se lee nada mas", async () => {
  const { resultado, leidas } = await fundar(rechazo("23514", "Ya tienes 3 comunidades activas."), { status: 200, body: [] });
  assert.deepEqual(resultado, { error: "Ya tienes 3 comunidades activas." });
  assert.deepEqual(leidas, []);
});
