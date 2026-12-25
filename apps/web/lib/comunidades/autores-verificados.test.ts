/**
 * En una comunidad, cada publicación dice si su autor tiene la identidad aprobada.
 *
 * Las funciones del muro traen el nivel del autor, pero no eso: se lee aparte, y si esa
 * lectura falla el muro sale igual, sin el sello. Corren los cargadores y la tarjeta reales.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../pruebas/supabase-falso";

const COMUNIDAD = "11111111-1111-4111-8111-111111111111";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FECHA = "2026-12-20T12:00:00Z";
const publicacion = (n: number, author_id: string): Fila => ({
  id: id(n), community_id: COMUNIDAD, author_id, author_nombre: author_id, author_foto: null, author_trust_level: "nuevo", community_nombre: "Vecinos",
  community_es_privada: false, cuerpo: "Hola", imagenes: [], created_at: FECHA, guardada_at: FECHA, likes_count: 0, comentarios_count: 0, le_di_like: false,
});
/** «ana» tiene la identidad aprobada; «beto» no. */
const MURO = [publicacion(1, "ana"), publicacion(2, "beto"), publicacion(3, "ana")];
const CAIDA = { status: 500, body: { code: "XX000", message: "caída", details: null, hint: null } };

function base(caida: boolean) {
  const sentry = sentryEspia();
  const lista = (filas: Fila[]) => (cuerpo: unknown) => ({ status: 200, body: filas.slice(0, (cuerpo as { result_limit?: number }).result_limit ?? 50) });
  const esLaLectura = (url: URL) => url.searchParams.get("is_verified") === "eq.true";
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: "yo" },
    tablas: {
      profiles: (url) => (esLaLectura(url) ? [{ id: "ana" }] : [{ nombre: "Yo", foto: null }]),
      community_posts: [{ id: id(1), created_at: FECHA, community_id: COMUNIDAD, parent_post_id: null }],
    },
    errores: caida ? { profiles: (url) => (esLaLectura(url) ? CAIDA : undefined) } : undefined,
    rpc: {
      detalle_comunidad: () => ({ status: 200, body: [{ id: COMUNIDAD, nombre: "Vecinos", disponible: true, soy_miembro: true, es_privada: false, mi_rol: "member" }] }),
      feed_muro_comunidad: lista(MURO), feed_comunidades_explorar: lista(MURO), publicaciones_guardadas: lista(MURO), publicaciones_fijadas_de_comunidad: lista(MURO.slice(0, 2)),
      total_publicaciones_guardadas: () => ({ status: 200, body: 3 }), comentarios_de_publicacion: lista([]), identidad_organizador: lista([]),
      eventos_de_comunidad: lista([]), eventos_de_publicaciones: lista([]), mis_comunidades: lista([]), mis_solicitudes_union: lista([]),
      estado_cuota_fundacion: () => ({ status: 200, body: null }),
    },
  });
  const stubs = {
    "@sentry/nextjs": sentry,
    "next/headers": { headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) },
    "next/navigation": { redirect: (a: string) => { throw new Error(`redirigió a ${a}`); } },
    "@/lib/revalidate-session": { revalidatePath: async () => {} },
    "@/lib/supabase/server": { createClient: async () => cliente },
    "@/lib/rate-limit": { enforce: async () => ({ ok: true }), getClientIp: () => "ip", readHeavyRateLimit: {}, writeRateLimit: {} },
    "@/lib/university-data": { getViewerUniversity: async () => null, getUniversitySellerIds: async () => [] },
  };
  return { cliente, peticiones, sentry, stubs };
}

type Base = ReturnType<typeof base>;
type Publicada = { id: string; author_verificada?: boolean };
type Lista = { items: Publicada[] };
const conSello = (filas: Publicada[]) => filas.filter((p) => p.author_verificada === true).map((p) => p.id);

const REALES = ["@vicino/shared", "@/lib/comunidades/tipos", "@/lib/comunidades/errores", "@/lib/comunidades/group-photo", "@/lib/comunidades/eventos/leer-eventos", "@/lib/comunidades/leer-comentarios", "@/lib/comunidades/eventos/vista-evento", "@/lib/comunidades/autores-verificados"];
const Pieza = () => null;
async function pagina(archivo: string, { stubs }: Base, pieza: Record<string, object>, params: object): Promise<Record<string, unknown>> {
  const { default: Pagina } = await cargarReal<{ default: (p: object) => Promise<unknown> }>(archivo, { stubs: { ...stubs, ...pieza }, aislarEntrada: { reales: REALES } });
  const [elemento] = buscarElementos(await Pagina({ params: Promise.resolve(params) }), Pieza);
  assert.ok(elemento?.props, "se pinta");
  return elemento.props;
}
const comunidad = (b: Base) => pagina("app/(marketplace)/comunidades/[id]/page.tsx", b, { "@/components/comunidades/muro-comunidad": { MuroComunidad: Pieza } }, { id: COMUNIDAD });

const SITIOS: Record<string, { leer: (b: Base) => Promise<Publicada[]>; conSello: string[]; todas: number }> = {
  "el muro de una comunidad": { leer: async (b) => (await comunidad(b)).initialPosts as Publicada[], todas: 3, conSello: [id(1), id(3)] },
  "las fijadas": { leer: async (b) => (await comunidad(b)).initialFijadas as Publicada[], todas: 2, conSello: [id(1)] },
  "más del muro": {
    leer: async ({ stubs }) => (await (await cargarReal<{ cargarMuro: (i: object) => Promise<Lista> }>("app/(marketplace)/comunidades/actions.ts", { stubs })).cargarMuro({ community_id: COMUNIDAD, cursor: null })).items,
    todas: 3, conSello: [id(1), id(3)],
  },
  "más del muro de todas": {
    leer: async ({ stubs }) => (await (await cargarReal<{ cargarMuroUnificado: (i: object) => Promise<Lista> }>("app/(marketplace)/comunidades/actions.ts", { stubs })).cargarMuroUnificado({ cursor: null })).items,
    todas: 3, conSello: [id(1), id(3)],
  },
  "las guardadas": {
    leer: async ({ stubs }) => (await (await cargarReal<{ cargarPublicacionesGuardadas: (i: object) => Promise<Lista> }>("app/(marketplace)/comunidades/acciones-muro.ts", { stubs })).cargarPublicacionesGuardadas({ cursor: null })).items,
    todas: 3, conSello: [id(1), id(3)],
  },
  "el hilo de una publicación": {
    leer: async (b) => [(await pagina("app/(marketplace)/comunidades/[id]/publicacion/[postId]/page.tsx", b, { "@/components/comunidades/hilo-publicacion": { HiloPublicacion: Pieza } }, { id: COMUNIDAD, postId: id(1) })).post as Publicada],
    todas: 1, conSello: [id(1)],
  },
  "el hilo de un evento": {
    leer: async ({ cliente, stubs }) => {
      const { leerHiloDeEvento } = await cargarReal<{ leerHiloDeEvento: (c: unknown, com: string, post: string) => Promise<{ post: Publicada } | null> }>("lib/comunidades/eventos/leer-eventos.ts", { stubs });
      return [(await leerHiloDeEvento(cliente, COMUNIDAD, id(1)))!.post];
    },
    todas: 1, conSello: [id(1)],
  },
  "Comunidades en Inicio": {
    leer: async ({ cliente, stubs }) => {
      const { getHomeSession } = await cargarReal<{ getHomeSession: (b: object, c: object) => Promise<{ value: { comunidades: { muro: { posts: Publicada[] } } } }> }>("lib/home-session-data.ts", { stubs });
      return (await getHomeSession({ feed: "comunidades" }, { supabase: cliente, user: { id: "yo" } })).value.comunidades.muro.posts;
    },
    todas: 3, conSello: [id(1), id(3)],
  },
};

for (const [donde, { leer, todas, conSello: esperadas }] of Object.entries(SITIOS)) {
  test(`${donde}: dice qué autores tienen la identidad aprobada`, async () => {
    const b = base(false);
    const filas = await leer(b);
    assert.equal(filas.length, todas);
    assert.deepEqual(conSello(filas), esperadas);
    assert.deepEqual(b.sentry.captureException.llamadas, []);
  });

  test(`${donde}: si no se pudo saber, sale todo igual, sin sello, y queda avisado`, async () => {
    const b = base(true);
    const filas = await leer(b);
    assert.equal(filas.length, todas);
    assert.deepEqual(conSello(filas), []);
    assert.ok(b.sentry.captureException.llamadas.length > 0);
    for (const [, contexto] of b.sentry.captureException.llamadas) assert.deepEqual(contexto, { tags: { action: "autores_verificados" } });
  });
}

test("un muro vacío no pregunta por nadie", async () => {
  const { conAutoresVerificados } = await cargarReal<{ conAutoresVerificados: (c: unknown, p: unknown[]) => Promise<unknown[]> }>("lib/comunidades/autores-verificados.ts", { stubs: { "@sentry/nextjs": sentryEspia() } });
  const { cliente, peticiones } = base(false);
  assert.deepEqual(await conAutoresVerificados(cliente, []), []);
  assert.equal(peticiones.length, 0);
});

test("la tarjeta enseña el sello de quien lo tiene y, si no, el nivel que ganó", async () => {
  const nada = async () => ({});
  const { PostCard } = await cargarReal<{ PostCard: ComponentType<Record<string, unknown>> }>("components/comunidades/post-card.tsx", {
    stubs: {
      sonner: { toast: { info() {}, success() {}, error() {} } },
      "@/lib/supabase/client": { createClient: () => ({}) },
      "@/app/(marketplace)/comunidades/actions": { alternarLike: nada, eliminarPublicacion: nada },
      "@/app/(marketplace)/comunidades/acciones-muro": { fijarPublicacion: nada, establecerPublicacionGuardada: nada },
      "@/components/shared/publication-options-sheet": { PublicationOptionsSheet: () => null },
      "@/components/moderation/report-modal": { ReportModal: () => null },
      "@/hooks/use-optimistic-mutation": { useOptimisticMutation: () => ({ mutate() {}, isPending: false }) },
    },
  });
  const pintar = (cambios: object) => renderToStaticMarkup(createElement(PostCard, { post: { ...MURO[0], ...cambios }, currentUserId: null, puedoReaccionar: false }));
  assert.match(pintar({ author_verificada: true }), /aria-label="Verificado"/);
  assert.doesNotMatch(pintar({ author_verificada: true }), /Nuevo/);
  assert.match(pintar({ author_verificada: true, author_trust_level: "elite" }), /Élite/);
  assert.doesNotMatch(pintar({ author_trust_level: "verificado" }), /Verificado/);
  assert.match(pintar({ author_trust_level: "verificado" }), /Activo/);
  // La que se acaba de publicar todavía no sabe el nivel de su autor: no enseña ninguno.
  assert.doesNotMatch(pintar({ author_trust_level: "" }), /Nuevo|Activo|Verificado/);
});
