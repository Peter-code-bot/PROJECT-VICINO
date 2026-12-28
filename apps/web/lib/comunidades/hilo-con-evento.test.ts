/** La publicacion de un evento abre con la fecha y el lugar, no solo con su titulo. */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type RespuestaFalsa } from "../pruebas/supabase-falso";

const C = "00000000-0000-4000-8000-000000000001";
const P = "00000000-0000-4000-8000-000000000002";
const EVENTO = { id: "00000000-0000-4000-8000-000000000003", community_id: C, post_id: P, titulo: "Tequio", lugar_nombre: "Parque", foto_path: null };
const HOY = "2026-12-20T12:00:00Z";

async function abrir(eventos: RespuestaFalsa) {
  const sentry = sentryEspia();
  const lista = (body: unknown[]) => () => ({ status: 200, body });
  const { cliente } = crearSupabaseFalso({
    usuario: { id: "yo" },
    tablas: { profiles: [{ nombre: "Yo", foto: null }], community_posts: [{ id: P, created_at: HOY, community_id: C, parent_post_id: null }] },
    rpc: {
      detalle_comunidad: lista([{ id: C, nombre: "Vecinos", disponible: true, soy_miembro: true, mi_rol: "member" }]),
      feed_muro_comunidad: lista([{ id: P, community_id: C, author_id: "ana", cuerpo: "Tequio", created_at: HOY }]),
      comentarios_de_publicacion: lista([]),
      eventos_de_publicaciones: (cuerpo) => {
        assert.deepEqual(cuerpo, { p_post_ids: [P] });
        return eventos;
      },
    },
  });
  const Hilo = () => null;
  const { default: Pagina } = await cargarReal<{ default: (p: object) => Promise<unknown> }>(
    "app/(marketplace)/comunidades/[id]/publicacion/[postId]/page.tsx",
    {
      stubs: {
        "@sentry/nextjs": sentry,
        "next/navigation": { redirect: (a: string) => assert.fail(`redirigió a ${a}`) },
        "@/lib/supabase/server": { createClient: async () => cliente },
        "@/components/comunidades/hilo-publicacion": { HiloPublicacion: Hilo },
        "@/components/comunidades/no-disponible": { ComunidadNoDisponible: () => null },
      },
    },
  );
  const [hilo] = buscarElementos(await Pagina({ params: Promise.resolve({ id: C, postId: P }) }), Hilo);
  assert.ok(hilo?.props, "se pinta el hilo");
  return { evento: hilo.props.evento, sentry };
}

test("el hilo recibe su evento", async () => {
  const { evento } = await abrir({ status: 200, body: [EVENTO] });
  assert.deepEqual(evento, { ...EVENTO, foto_url: null });
});

test("sin evento, o si no se pudo leer, es una publicacion como cualquier otra", async () => {
  assert.equal((await abrir({ status: 200, body: [] })).evento, undefined);
  const { evento, sentry } = await abrir({ status: 500, body: { code: "XX000", message: "caída", details: null, hint: null } });
  assert.equal(evento, undefined);
  assert.equal(sentry.captureException.llamadas.length, 1);
});
