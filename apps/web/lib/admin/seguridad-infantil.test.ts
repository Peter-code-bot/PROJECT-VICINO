/**
 * Que contenidos de una cola se reportaron por seguridad infantil: la misma
 * regla que aplica la base al restaurar.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { ReportTargetType } from "@vicino/shared";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../pruebas/supabase-falso";

type Leer = (tipo: Exclude<ReportTargetType, "user">, ids: string[]) => Promise<Map<string, true | "sin_comprobar">>;

const FALLO: RespuestaFalsa = { status: 500, body: { code: "XX000", message: "fallo sintetico" } };

async function preparar(tablas: Record<string, Fila[]>, errores: Record<string, RespuestaFalsa> = {}) {
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: null, tablas, errores });
  const sentry = sentryEspia();
  const { reportadosPorSeguridadInfantil } = await cargarReal<{ reportadosPorSeguridadInfantil: Leer }>(
    "lib/admin/seguridad-infantil.ts",
    {
      aislarEntrada: { reales: [] },
      stubs: {
        "@sentry/nextjs": sentry,
        "@/lib/supabase/admin": { createAdminClient: () => cliente },
      },
    },
  );
  const leido = () =>
    peticiones.map(({ recurso, url }) => ({ recurso, filtros: Object.fromEntries(new URL(url).searchParams) }));
  return { leer: reportadosPorSeguridadInfantil, leido, sentry };
}

test("cuenta el reporte abierto y el cerrado, y pide cada contenido una vez", async () => {
  const { leer, leido } = await preparar({ reports: [{ target_id: "a" }, { target_id: "a" }] });
  assert.deepEqual([...(await leer("listing", ["a", "b", "a"]))], [["a", true]]);
  assert.deepEqual(leido(), [
    { recurso: "reports", filtros: { select: "target_id", reason: "eq.child_safety", target_id: "in.(a,b)" } },
  ]);
});

test("un evento y la publicacion de su hilo cuentan como uno, en las dos colas", async () => {
  const community_events = [
    { id: "evento", post_id: "hilo" },
    { id: "sin-hilo", post_id: null },
  ];
  const deEventos = await preparar({ community_events, reports: [{ target_id: "hilo" }] });
  assert.deepEqual([...(await deEventos.leer("community_event", ["evento", "sin-hilo"]))], [["evento", true]]);
  assert.equal(deEventos.leido()[0]?.filtros.id, "in.(evento,sin-hilo)");
  assert.equal(deEventos.leido()[1]?.filtros.target_id, "in.(evento,sin-hilo,hilo)");

  const deMuro = await preparar({ community_events, reports: [{ target_id: "evento" }] });
  assert.deepEqual([...(await deMuro.leer("community_post", ["hilo", "otra"]))], [["hilo", true]]);
  assert.equal(deMuro.leido()[0]?.filtros.post_id, "in.(hilo,otra)");
});

test("si algo no se pudo leer van todos, como sin comprobar, y queda registrado", async () => {
  for (const tabla of ["reports", "community_events"]) {
    const { leer, sentry } = await preparar({ community_events: [], reports: [] }, { [tabla]: FALLO });
    assert.deepEqual([...(await leer("community_post", ["a", "b"]))], [["a", "sin_comprobar"], ["b", "sin_comprobar"]], tabla);
    assert.equal(sentry.captureException.llamadas.length, 1, tabla);
  }
});

test("sin contenidos no se lee nada", async () => {
  const { leer, leido } = await preparar({});
  assert.equal((await leer("community_event", [])).size, 0);
  assert.deepEqual(leido(), []);
});
