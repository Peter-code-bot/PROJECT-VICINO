/**
 * Las fotos que se subieron y no se usaron las quita el servidor: la sesion no
 * puede quitar archivos del almacen. Solo las de quien pregunta, y solo si nada
 * las lleva.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

const COMUNIDAD = "00000000-0000-4000-8000-000000000001";
const YO = "00000000-0000-4000-8000-000000000002";
const OTRA = "00000000-0000-4000-8000-000000000003";
const EVENTO = "00000000-0000-4000-8000-000000000004";
const RUTA = `${COMUNIDAD}/${YO}/a.webp`;
const DOS = `${COMUNIDAD}/${YO}/b.webp`;
const FALLO: RespuestaFalsa = { status: 500, body: { code: "XX000", message: "fallo sintetico" } };

interface Escena {
  usuario?: string | null;
  tablas?: Record<string, Fila[]>;
  fallan?: string[];
  freno?: { ok: true } | { ok: false; error: string };
  /** Lo que contesta el almacen al quitar. */
  almacen?: (rutas: string[]) => { data: Array<{ name: string }> | null; error: unknown };
}

async function descartar(rutas: unknown, {
  usuario = YO, tablas = {}, fallan = [], freno = { ok: true },
  almacen = (pedidas) => ({ data: pedidas.map((name) => ({ name })), error: null }),
}: Escena = {}) {
  const quitadas: Array<[string, string[]]> = [];
  const servidor = crearSupabaseFalso({
    usuario: null,
    tablas: { community_posts: [], community_events: [], reports: [], ...tablas },
    errores: Object.fromEntries(fallan.map((tabla) => [tabla, FALLO])),
  });
  const storage = {
    from: (bucket: string) => ({
      remove: async (pedidas: string[]) => { quitadas.push([bucket, pedidas]); return almacen(pedidas); },
    }),
  };
  const sentry = sentryEspia();
  const { descartarFotos } = await cargarReal<{ descartarFotos: (rutas: unknown) => Promise<void> }>(
    "app/(marketplace)/comunidades/acciones-fotos.ts",
    {
      stubs: {
        "@sentry/nextjs": sentry,
        "@/lib/supabase/server": { createClient: async () => crearSupabaseFalso({ usuario: usuario ? { id: usuario } : null }).cliente },
        "@/lib/supabase/admin": { createAdminClient: () => ({ ...servidor.cliente, storage }) },
        "@/lib/rate-limit": { enforce: async () => freno, writeRateLimit: null },
      },
    },
  );
  assert.equal(await descartarFotos(rutas), undefined, "no cuenta que encontro");
  return {
    quitadas,
    leidas: servidor.peticiones.map(({ recurso }) => recurso),
    peticiones: servidor.peticiones,
    avisados: sentry.captureException.llamadas.map(([, contexto]) => (contexto?.tags as { action: string }).action),
  };
}

test("quita del almacen lo que se subio y nadie lleva", async () => {
  const { quitadas, avisados, peticiones } = await descartar([RUTA, DOS]);
  assert.deepEqual(quitadas, [["community-media", [RUTA, DOS]]]);
  assert.deepEqual(avisados, []);
  // Se busca en todo lo guardado: lo oculto y lo eliminado que se conserva tambien las lleva.
  const publicaciones = new URL(peticiones.find(({ recurso }) => recurso === "community_posts")!.url).searchParams;
  assert.deepEqual([publicaciones.get("imagenes")?.startsWith("ov."), publicaciones.has("is_hidden"), publicaciones.has("eliminada_at")], [true, false, false]);
});

test("solo atiende las de quien pregunta, y nada que no sea una lista de rutas", async () => {
  const ajenas = [
    [`${COMUNIDAD}/${OTRA}/a.webp`], [RUTA, `${COMUNIDAD}/${OTRA}/a.webp`], [`${COMUNIDAD}/${YO}/../${OTRA}/a.webp`],
    [`otra-cosa/${YO}/a.webp`], [], "todas", null, [1], Array.from({ length: 5 }, (_, i) => `${COMUNIDAD}/${YO}/${i}.webp`),
  ];
  for (const rutas of ajenas) {
    const { quitadas, leidas } = await descartar(rutas);
    assert.deepEqual([quitadas, leidas], [[], []], JSON.stringify(rutas));
  }
  for (const escena of [{ usuario: null }, { freno: { ok: false, error: "espera" } }] satisfies Escena[]) {
    assert.deepEqual((await descartar([RUTA], escena)).quitadas, []);
  }
});

test("se queda la que lleva una publicacion o un evento", async () => {
  const enUnaPublicacion = await descartar([RUTA, DOS], { tablas: { community_posts: [{ imagenes: [RUTA] }] } });
  assert.deepEqual(enUnaPublicacion.quitadas, [["community-media", [DOS]]]);
  const enUnEvento = await descartar([RUTA], { tablas: { community_events: [{ id: EVENTO, foto_path: RUTA }] } });
  assert.deepEqual(enUnEvento.quitadas, []);
});

test("si se reporto un evento de esa comunidad, sea de quien sea, no se quita ninguna", async () => {
  const { quitadas, avisados, peticiones } = await descartar([RUTA], {
    tablas: { community_events: [{ id: EVENTO, foto_path: null }], reports: [{ target_id: EVENTO }] },
  });
  assert.deepEqual([quitadas, avisados], [[], []]);
  // Quien modera tambien pone su foto en eventos de otra persona.
  const eventos = peticiones.filter(({ recurso }) => recurso === "community_events").map(({ url }) => new URL(url).searchParams);
  assert.deepEqual(eventos.map((filtros) => filtros.has("creado_por")), [false, false]);
});

test("si no se pudo comprobar, no se quita nada y se avisa", async () => {
  for (const [tabla, tablas] of [
    ["community_posts", {}], ["community_events", {}], ["reports", { community_events: [{ id: EVENTO, foto_path: null }] }],
  ] as const) {
    const { quitadas, avisados } = await descartar([RUTA], { fallan: [tabla], tablas: tablas as Record<string, Fila[]> });
    assert.deepEqual([quitadas, avisados], [[], ["descartar_fotos_de_comunidad"]], tabla);
  }
});

test("si el almacen falla o quita menos de las pedidas, se avisa", async () => {
  const fallo = await descartar([RUTA], { almacen: () => ({ data: null, error: new Error("almacen caido") }) });
  const menos = await descartar([RUTA, DOS], { almacen: () => ({ data: [{ name: RUTA }], error: null }) });
  for (const { avisados } of [fallo, menos]) assert.deepEqual(avisados, ["descartar_fotos_de_comunidad"]);
});
