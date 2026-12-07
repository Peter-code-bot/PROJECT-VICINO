import assert from "node:assert/strict";
import test from "node:test";
import { mapCoverageRequestSchema } from "@vicino/shared";
import { cargarReal, sentryEspia } from "../../../../../lib/pruebas/cargar-real";

// La ruta del mapa sobre el punto publico autorizado (GEO-PUB-EXACT).
//
// - v3 y v4 ya no las ejecuta un cliente (20261206234000). La ruta llama a
//   search_map_publications_v5 con el cliente de servicio y le pasa en p_viewer
//   el usuario que verifico con getUser: asi la base sigue aplicando los
//   bloqueos y la clave de cursor de cada quien (20261207010000).
// - La rejilla aproximada la pone el servidor segun VICINO_MAPA_RPC; ni la
//   rejilla ni quien mira pueden venir del cliente.
// - Si v5 falta (migracion pendiente; el preview usa la base de produccion) se
//   cae a v2 con el cliente del visitante, aunque la variable pida v3: v3 ya no
//   la ejecuta un cliente y con service_role se perderian los bloqueos.
// - El punto exacto de una celda llega al navegador porque el contrato lo declara.

type Ruta = typeof import("./route");

const USUARIO = "00000000-0000-4000-8000-000000000001";
const CELDA_EXACTA = { x: -98206, y: 19041, count: 1, seller_count: 1, punto: { lat: 19.04138, lng: -98.20637 } };
const RESPUESTA = {
  query_key: "a".repeat(32), projection_version: 2, as_of: "2026-11-08T00:00:00Z",
  features: [{ id: "cell:1:-98206:19041", public_lat: 19.04138, public_lng: -98.20637, count: 1, seller_count: 1,
    bounds: { west: -98.20637, south: 19.04138, east: -98.20637, north: 19.04138 }, precision: "exacta" }],
  listings: [], total: 1, seller_total: 1, list_total: 0, next_cursor: null, list_seller_total: 0,
  revision: "b".repeat(32), cells: [CELDA_EXACTA], next_cell_cursor: null, complete: true,
};

interface Llamada { cliente: "servicio" | "visitante"; nombre: string; args: Record<string, unknown> }
interface Opciones {
  faltaV5?: boolean;
  errorV5?: { code: string; message: string };
  usuario?: { id: string } | null | "auth-caido";
}

async function cargar(opciones: Opciones = {}) {
  const llamadas: Llamada[] = [];
  const crearCliente = (cliente: Llamada["cliente"]) => ({
    rpc: (nombre: string, args: Llamada["args"]) => {
      llamadas.push({ cliente, nombre, args });
      let resultado: { data: unknown; error: unknown } = { data: RESPUESTA, error: null };
      if (nombre === "search_map_publications_v5" && opciones.faltaV5) {
        resultado = { data: null, error: { code: "PGRST202", message: "Could not find the function" } };
      } else if (nombre === "search_map_publications_v5" && opciones.errorV5) {
        resultado = { data: null, error: opciones.errorV5 };
      }
      return { abortSignal: async () => resultado };
    },
  });
  const usuario = opciones.usuario === undefined ? { id: USUARIO } : opciones.usuario;
  const sentry = sentryEspia();
  const ruta = await cargarReal<Ruta>("app/api/publications/map/coverage/route.ts", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => crearCliente("visitante") },
      "@/lib/supabase/admin": { createAdminClient: () => crearCliente("servicio") },
      "@/lib/session-auth": {
        usuarioOInvitado: async () => {
          if (usuario === "auth-caido") throw new Error("VICINO_AUTH_NO_DISPONIBLE");
          return usuario;
        },
      },
      "@/lib/rate-limit": { readHeavyRateLimit: null, enforce: async () => ({ ok: true }), getClientIp: () => "203.0.113.7" },
      "@sentry/nextjs": sentry,
    },
  });
  return { ruta, llamadas, sentry };
}

const CONSULTA = { action: "overview", query: { bounds: { west: -98.3, south: 18.95, east: -98.1, north: 19.15 } }, coverage_center: null };
// Lo que la ruta manda a la base: la peticion ya validada, con sus valores por defecto.
const VALIDADA = mapCoverageRequestSchema.parse(CONSULTA);

function peticion(extra: Record<string, unknown> = {}): Request {
  return new Request("https://vicinomarket.com/api/publications/map/coverage", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...CONSULTA, ...extra }),
  });
}

async function conVariable<T>(valor: string | undefined, fn: () => Promise<T>): Promise<T> {
  const antes = process.env.VICINO_MAPA_RPC;
  if (valor === undefined) delete process.env.VICINO_MAPA_RPC; else process.env.VICINO_MAPA_RPC = valor;
  try { return await fn(); } finally {
    if (antes === undefined) delete process.env.VICINO_MAPA_RPC; else process.env.VICINO_MAPA_RPC = antes;
  }
}

const resumen = (llamadas: Llamada[]) => llamadas.map((l) => [l.cliente, l.nombre]);

test("llama a v5 con el cliente de servicio, la rejilla de 1 km y quien mira; el punto exacto llega", async () => {
  const f = await cargar();
  const r = await conVariable(undefined, () => f.ruta.POST(peticion()));
  assert.equal(r.status, 200);
  assert.deepEqual(resumen(f.llamadas), [["servicio", "search_map_publications_v5"]]);
  assert.deepEqual(f.llamadas[0]?.args, { p_request: { ...VALIDADA, rejilla: 2 }, p_viewer: USUARIO });
  const cuerpo = await r.json();
  assert.deepEqual(cuerpo.cells[0].punto, CELDA_EXACTA.punto);
  assert.equal(cuerpo.features[0].precision, "exacta");
});

test("con VICINO_MAPA_RPC=v3 la rejilla aproximada es la de ~110 m, tambien por el cliente de servicio", async () => {
  const f = await cargar();
  await conVariable("v3", () => f.ruta.POST(peticion()));
  assert.deepEqual(resumen(f.llamadas), [["servicio", "search_map_publications_v5"]]);
  assert.deepEqual(f.llamadas[0]?.args, { p_request: { ...VALIDADA, rejilla: 3 }, p_viewer: USUARIO });
});

test("el cliente no elige la rejilla ni a quien representa: la peticion estricta lo rechaza", async () => {
  for (const extra of [{ rejilla: 3 }, { viewer: "00000000-0000-4000-8000-000000000002" }, { p_viewer: "00000000-0000-4000-8000-000000000002" }]) {
    const f = await cargar();
    const r = await f.ruta.POST(peticion(extra));
    assert.equal(r.status, 400, JSON.stringify(extra));
    assert.equal(f.llamadas.length, 0, JSON.stringify(extra));
  }
});

test("sin sesion verificada no se consulta nada con service_role", async () => {
  const invitado = await cargar({ usuario: null });
  assert.equal((await invitado.ruta.POST(peticion())).status, 401);
  assert.equal(invitado.llamadas.length, 0);
  const authCaido = await cargar({ usuario: "auth-caido" });
  assert.equal((await authCaido.ruta.POST(peticion())).status, 503);
  assert.equal(authCaido.llamadas.length, 0);
});

test("si v5 no existe cae a v2 con el cliente del visitante, sin rejilla ni quien mira, y avisa una vez", async () => {
  const f = await cargar({ faltaV5: true });
  const r = await conVariable(undefined, () => f.ruta.POST(peticion()));
  assert.equal(r.status, 200);
  assert.deepEqual(resumen(f.llamadas), [["servicio", "search_map_publications_v5"], ["visitante", "search_map_publications_v2"]]);
  assert.deepEqual(f.llamadas[1]?.args, { p_request: VALIDADA });
  await conVariable(undefined, () => f.ruta.POST(peticion()));
  assert.equal(f.sentry.captureMessage.llamadas.length, 1);

  // v3 ya no la ejecuta un cliente: aunque la variable la pida, la caida es v2.
  const conV3 = await cargar({ faltaV5: true });
  assert.equal((await conVariable("v3", () => conV3.ruta.POST(peticion()))).status, 200);
  assert.deepEqual(resumen(conV3.llamadas), [["servicio", "search_map_publications_v5"], ["visitante", "search_map_publications_v2"]]);
});

test("otros errores de v5 no caen a otra funcion: 22023 es 409 y el resto 503", async () => {
  const caducado = await cargar({ errorV5: { code: "22023", message: "Invalid coverage request" } });
  assert.equal((await caducado.ruta.POST(peticion())).status, 409);
  assert.deepEqual(resumen(caducado.llamadas), [["servicio", "search_map_publications_v5"]]);
  const sinPermiso = await cargar({ errorV5: { code: "42501", message: "permission denied" } });
  assert.equal((await sinPermiso.ruta.POST(peticion())).status, 503);
  assert.deepEqual(resumen(sinPermiso.llamadas), [["servicio", "search_map_publications_v5"]]);
});
