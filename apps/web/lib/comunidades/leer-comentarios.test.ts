/** En un hilo de mas de una pagina tambien llegan los ultimos, sin hueco ni repetidos. */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../pruebas/supabase-falso";

const HILO = "00000000-0000-4000-8000-0000000000ff";
const comentario = (n: number): Fila => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  created_at: new Date(Date.UTC(2026, 11, 20, 12, n)).toISOString(),
});

async function leer(cuantos: number, falla = false) {
  const todos = Array.from({ length: cuantos }, (_, i) => comentario(i + 1));
  const sentry = sentryEspia();
  const { cliente } = crearSupabaseFalso({
    usuario: { id: "yo" },
    tablas: {
      community_posts: (url) => {
        assert.equal(url.searchParams.get("parent_post_id"), `eq.${HILO}`);
        assert.equal(url.searchParams.get("is_hidden"), "eq.false");
        return [...todos].reverse().slice(Number(url.searchParams.get("offset")));
      },
    },
    errores: falla ? { community_posts: { status: 500, body: { code: "XX000", message: "caída", details: null, hint: null } } } : undefined,
    rpc: {
      comentarios_de_publicacion: (cuerpo) => {
        const { cursor_id: desde, result_limit: limite } = cuerpo as { cursor_id?: string; result_limit: number };
        const inicio = desde ? todos.findIndex((c) => c.id === desde) + 1 : 0;
        return { status: 200, body: todos.slice(inicio, inicio + limite) };
      },
    },
  });
  const { leerComentarios } = await cargarReal<typeof import("./leer-comentarios")>("lib/comunidades/leer-comentarios.ts", {
    stubs: { "@sentry/nextjs": sentry },
  });
  const { comentarios, recientes, cursor } = await leerComentarios(cliente as unknown as Parameters<typeof leerComentarios>[0], HILO);
  const numeros = (filas: Array<{ id: string }>) => filas.map((c) => Number(c.id.slice(-12)));
  return { primeros: numeros(comentarios), recientes: numeros(recientes), cursor, sentry };
}
const hasta = (n: number, desde = 1) => Array.from({ length: n - desde + 1 }, (_, i) => desde + i);

test("un hilo corto llega entero", async () => {
  assert.deepEqual({ ...(await leer(12)), sentry: null }, { primeros: hasta(12), recientes: [], cursor: null, sentry: null });
});

test("uno largo trae los 30 primeros y los 10 ultimos", async () => {
  const { primeros, recientes, cursor } = await leer(100);
  assert.deepEqual(primeros, hasta(30));
  assert.deepEqual(recientes, hasta(100, 91));
  assert.equal(cursor?.id, comentario(30).id);
});

for (const cuantos of [31, 40]) {
  test(`con ${cuantos} no falta nada en medio: llegan todos seguidos`, async () => {
    const { primeros, recientes, cursor } = await leer(cuantos);
    assert.deepEqual(primeros, hasta(cuantos));
    assert.deepEqual(recientes, []);
    assert.equal(cursor, null);
  });
}

test("si los ultimos no se pueden leer, el hilo abre igual y queda avisado", async () => {
  const { primeros, recientes, cursor, sentry } = await leer(100, true);
  assert.deepEqual(primeros, hasta(30));
  assert.deepEqual(recientes, []);
  assert.equal(cursor?.id, comentario(30).id);
  assert.equal(sentry.captureException.llamadas.length, 1);
});
