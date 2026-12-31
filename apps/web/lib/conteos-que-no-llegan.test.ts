/**
 * Un conteo que no llegó no es un cero. La librería puede darlo sin error y sin número
 * (un 404 a una petición sin cuerpo), y ahí ninguna pantalla enseña un 0.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "./pruebas/cargar-real";
import { crearSupabaseFalso, type OpcionesSupabaseFalso, type RespuestaFalsa } from "./pruebas/supabase-falso";

const YO = { id: "00000000-0000-4000-8000-0000000000b1" };
const SIN_NUMERO: RespuestaFalsa = { status: 404, body: null };
const CAIDA: RespuestaFalsa = { status: 500, body: { code: "57014", message: "timeout", details: null, hint: null } };

const base = (opciones: Partial<OpcionesSupabaseFalso>) => crearSupabaseFalso({ usuario: YO, ...opciones }).cliente;

test("el globo de avisos: si el conteo no llega lo dice, para que se quede el número que había", async () => {
  const contar = async (opciones: Partial<OpcionesSupabaseFalso>) => {
    const { getTotalUnreadNotifications } = await cargarReal<typeof import("../app/(marketplace)/notificaciones/actions")>(
      "app/(marketplace)/notificaciones/actions.ts",
      {
        stubs: {
          "@sentry/nextjs": sentryEspia(),
          "@/lib/supabase/server": { createClient: async () => base(opciones) },
          "@/lib/revalidate-session": { revalidatePath: async () => {} },
        },
      },
    );
    return getTotalUnreadNotifications();
  };
  assert.deepEqual(await contar({ tablas: { notifications: [{ id: "1" }, { id: "2" }] } }), { count: 2, userId: YO.id, error: null });
  assert.deepEqual(await contar({ tablas: { notifications: [] } }), { count: 0, userId: YO.id, error: null });
  for (const fallo of [CAIDA, SIN_NUMERO]) {
    assert.equal((await contar({ errores: { notifications: fallo } })).error, "No se pudo actualizar el contador", String(fallo.status));
  }
});

test("seguidores y seguidos del perfil: si uno no se pudo contar, la lectura falla y la pantalla deja reintentar", async () => {
  const contar = async (opciones: Partial<OpcionesSupabaseFalso>) => {
    const { getProfileSession } = await cargarReal<typeof import("./profile-session-data")>("lib/profile-session-data.ts", {
      stubs: { "server-only": {}, "@/lib/supabase/server": {}, "@/lib/session-auth": {} },
    });
    return getProfileSession("counts", { supabase: base(opciones) as never, user: YO });
  };
  assert.deepEqual((await contar({ tablas: { store_follows: [{ id: "1" }] } }))?.value, { followers: 1, following: 1 });
  assert.deepEqual((await contar({ tablas: { store_follows: [] } }))?.value, { followers: 0, following: 0 });
  await assert.rejects(contar({ errores: { store_follows: SIN_NUMERO } }), /contar/);
  const soloSeguidos = (url: URL) => (url.searchParams.has("follower_id") ? SIN_NUMERO : undefined);
  await assert.rejects(contar({ tablas: { store_follows: [{ id: "1" }] }, errores: { store_follows: soloSeguidos } }), /contar/);
});
