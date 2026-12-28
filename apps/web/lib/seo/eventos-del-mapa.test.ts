/** El mapa del sitio también lleva los eventos que abren sin sesión: los de comunidades públicas que todavía no pasan. */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, espia } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../pruebas/supabase-falso";
import { urlPublicaEvento } from "../comunidades/eventos/vista-evento";

const AHORA = new Date("2026-12-28T18:00:00Z");
const evento = (n: number, inicia_at: string, termina_at: string | null = null): Fila => ({
  id: `00000000-0000-4000-8000-0000000000e${n}`, community_id: "00000000-0000-4000-8000-0000000000c1",
  inicia_at, termina_at, cancelado_at: null, cupo: null, asistentes_count: 0,
});
const MANANA = evento(1, "2026-12-29T18:00:00Z");
const EN_CURSO = evento(2, "2026-12-27T18:00:00Z", "2026-12-30T18:00:00Z");
const PASADO = evento(3, "2026-12-27T18:00:00Z");

async function pedir(caso: { eventos?: Fila[]; fallo?: boolean; sinLlave?: boolean }) {
  const reportarError = espia();
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: null,
    tablas: { community_events: caso.eventos ?? [] },
    errores: caso.fallo ? { community_events: { status: 500, body: { code: "XX000", message: "caida" } } } : {},
  });
  const { eventosDelMapa } = await cargarReal<typeof import("./eventos-del-mapa")>("lib/seo/eventos-del-mapa.ts", {
    stubs: {
      "@/lib/supabase/admin": { createAdminClient: () => { if (caso.sinLlave) throw new Error("supabaseKey is required."); return cliente; } },
      "@/lib/observability/reportar": { reportarError },
    },
  });
  return { urls: await eventosDelMapa(AHORA), peticiones, reportes: reportarError.llamadas };
}

test("lleva la dirección pública de los que no han terminado", async () => {
  const { urls } = await pedir({ eventos: [EN_CURSO, PASADO, MANANA] });
  assert.deepEqual(urls, [EN_CURSO, MANANA].map(({ id, community_id }) => urlPublicaEvento(String(community_id), String(id))));
});

test("solo pide los de comunidades públicas a la vista, sin cancelar ni ocultar", async () => {
  const { peticiones } = await pedir({});
  assert.equal(peticiones.length, 1);
  const filtros = Object.fromEntries(new URL(peticiones[0]!.url).searchParams);
  assert.match(filtros.select ?? "", /communities!community_events_community_id_fkey!inner\(/);
  assert.equal(filtros["communities.es_privada"], "eq.false");
  assert.equal(filtros["communities.is_hidden"], "eq.false");
  assert.equal(filtros["communities.archived_at"], "is.null");
  assert.equal(filtros.cancelado_at, "is.null");
  assert.equal(filtros.oculto_por_moderacion, "eq.false");
  assert.equal(filtros.inicia_at, "gte.2026-12-14T18:00:00.000Z", "un evento dura a lo más 14 días");
  assert.equal(filtros.limit, "1000");
});

test("si no se pueden leer, el mapa sale sin ellos y se reporta", async () => {
  for (const caso of [{ fallo: true }, { sinLlave: true }]) {
    const { urls, reportes } = await pedir(caso);
    assert.deepEqual(urls, []);
    assert.equal(reportes.length, 1);
  }
});
