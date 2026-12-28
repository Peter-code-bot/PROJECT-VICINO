/**
 * /comunidades a secas manda a la seccion de Comunidades del inicio. Sin esta
 * pagina la direccion daba 404, tambien al volver de iniciar sesion.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { requiereSesion } from "../auth/acceso-invitado";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";

test("el titulo de una comunidad solo se pide con sesion, que es cuando la pagina se abre", async () => {
  const pedidos: string[] = [];
  let session: object | null = null;
  const { generateMetadata } = await cargarReal<{ generateMetadata: (p: object) => Promise<{ title: string }> }>(
    "app/(marketplace)/comunidades/[id]/page.tsx",
    {
      aislarEntrada: { reales: [] },
      stubs: {
        "@sentry/nextjs": sentryEspia(),
        "@/lib/supabase/server": {
          createClient: async () => ({
            auth: { getSession: async () => ({ data: { session }, error: null }) },
            rpc: async (nombre: string) => {
              pedidos.push(nombre);
              return { data: [{ nombre: "Vecinos" }], error: null };
            },
          }),
        },
      },
    },
  );
  const titulo = async () => (await generateMetadata({ params: Promise.resolve({ id: "11111111-1111-4111-8111-111111111111" }) })).title;
  assert.equal(await titulo(), "Comunidad");
  assert.deepEqual(pedidos, []);
  session = {};
  assert.equal(await titulo(), "Vecinos — Comunidades");
  assert.deepEqual(pedidos, ["detalle_comunidad"]);
});

test("/comunidades lleva a la seccion de Comunidades del inicio, que tambien se ve sin cuenta", async () => {
  const destinos: string[] = [];
  const pagina = await cargarReal<{ default: () => unknown }>("app/(marketplace)/comunidades/page.tsx", {
    stubs: {
      "next/navigation": {
        redirect: (ruta: string) => {
          destinos.push(ruta);
          throw new Error("NEXT_REDIRECT");
        },
      },
    },
  });
  assert.throws(() => pagina.default(), /NEXT_REDIRECT/);
  assert.deepEqual(destinos, ["/?feed=comunidades"]);
  // Sin cuenta se llega igual: pedir sesion en la direccion corta mandaba a /login para ensenar algo publico.
  for (const ruta of ["/comunidades", "/?feed=comunidades"]) assert.equal(requiereSesion(ruta), false, ruta);
});
