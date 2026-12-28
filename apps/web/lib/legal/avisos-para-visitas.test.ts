/** A una visita, la lista de cambios legales anunciados se le contesta un rato con la misma; con cuenta se pregunta siempre. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type RespuestaFalsa } from "../pruebas/supabase-falso";

const Banner = () => null;
const AVISO = { documento: "terminos", version: "2.0" };
const RECURSO = "rpc/avisos_legales_pendientes";

/** El marco de la app, cargado una vez, y lo que contesta la base cada vez que se pinta. */
async function marco(usuario: { id: string } | null) {
  let contesta: RespuestaFalsa = { status: 200, body: [AVISO] };
  const { cliente, peticiones } = crearSupabaseFalso({ usuario, rpc: { avisos_legales_pendientes: () => contesta, mi_perfil: () => ({ status: 200, body: [] }) } });
  const { default: Marco } = await cargarReal<{ default: (p: { children: null }) => Promise<unknown> }>("app/(marketplace)/layout.tsx", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "next/headers": { cookies: async () => ({ get: () => undefined }), headers: async () => new Headers({ "x-vicino-legal-confirmed": usuario?.id ?? "" }) },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/components/legal/banner-cambio-legal": { BannerCambioLegal: Banner },
      "@/lib/chat/nucleos/no-leidos": { contarNoLeidos: async () => ({ count: 0 }) },
    },
    aislarEntrada: { reales: ["react", "@vicino/shared", "@/lib/navigation/rutas-legales", "@/lib/auth/confirmacion-legal", "@/lib/legal/avisos-para-visitas"] },
  });
  return {
    abrir: async () => (buscarElementos(await Marco({ children: null }), Banner)[0]?.props?.avisos as unknown[]).length,
    consultas: () => peticiones.filter((p) => p.recurso === RECURSO).length,
    contestar: (respuesta: RespuestaFalsa) => { contesta = respuesta; },
  };
}

test("una visita ve el anuncio en cada página con una sola consulta", async () => {
  const app = await marco(null);
  assert.deepEqual([await app.abrir(), await app.abrir(), await app.abrir()], [1, 1, 1]);
  assert.equal(app.consultas(), 1);
});

test("uno nuevo le llega en tres minutos", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-28T12:00:00Z") });
  const app = await marco(null);
  app.contestar({ status: 200, body: [] });
  assert.equal(await app.abrir(), 0);
  app.contestar({ status: 200, body: [AVISO] });
  t.mock.timers.tick(3 * 60_000 - 1);
  assert.equal(await app.abrir(), 0);
  t.mock.timers.tick(1);
  assert.equal(await app.abrir(), 1);
});

test("si no se pudo leer no se guarda: la siguiente página vuelve a preguntar", async () => {
  const app = await marco(null);
  app.contestar({ status: 500, body: { message: "se cortó" } });
  assert.equal(await app.abrir(), 0);
  app.contestar({ status: 200, body: [AVISO] });
  assert.equal(await app.abrir(), 1);
});

test("con cuenta se pregunta en cada página", async () => {
  const app = await marco({ id: "00000000-0000-4000-8000-000000000001" });
  await app.abrir();
  await app.abrir();
  assert.equal(app.consultas(), 2);
});
