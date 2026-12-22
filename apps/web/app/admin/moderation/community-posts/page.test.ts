/**
 * Las fotos en la cola de publicaciones de comunidad reportadas.
 *
 * El bucket es privado y su regla solo deja leer lo de una comunidad privada a
 * sus miembros, sin excepcion para quien modera: se firman con el cliente de
 * servidor. Que sin rol no se llega a crear ese cliente lo prueba
 * app/admin/pages-rsc-guards.test.ts.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal, sentryEspia } from "../../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila } from "../../../../lib/pruebas/supabase-falso";

const MODERADOR = "00000000-0000-4000-8000-000000000001";
const PERSONA = "00000000-0000-4000-8000-000000000002";
const COMUNIDAD = "00000000-0000-4000-8000-000000000003";
const PUBLICACION = "00000000-0000-4000-8000-000000000004";
const COMENTARIO = "00000000-0000-4000-8000-000000000005";
const ruta = (archivo: string) => `${COMUNIDAD}/${PERSONA}/${archivo}.webp`;
const firmada = (path: string) => `https://storage.synthetic.invalid/${path}?sig=1`;

const PERFIL = { es_vendedor: false, seller_type: null, nombre_negocio: null, user_id: "persona" };
const REPORTE: Fila = {
  id: "00000000-0000-4000-8000-000000000006",
  reason: "spam",
  description: null,
  status: "pending",
  created_at: "2026-12-21T18:00:00Z",
  target_id: PUBLICACION,
  reporter_id: PERSONA,
};
const FILA: Fila = {
  id: PUBLICACION,
  cuerpo: "Texto de la publicacion",
  imagenes: [ruta("a"), ruta("b")],
  community_id: COMUNIDAD,
  author_id: PERSONA,
  parent_post_id: null,
  is_hidden: true,
  created_at: "2026-12-21T17:00:00Z",
  autor: { ...PERFIL, nombre: "Quien Publica" },
  comunidad: { nombre: "Comunidad privada" },
};

async function pintarCola({
  reportes = [REPORTE],
  publicaciones = [FILA],
  sinFirma = [],
}: { reportes?: Fila[]; publicaciones?: Fila[]; sinFirma?: string[] } = {}) {
  const sesion = crearSupabaseFalso({
    usuario: { id: MODERADOR },
    tablas: {
      user_roles: [{ role: "moderator" }],
      reports: reportes,
      community_posts: publicaciones,
      profiles: [{ ...PERFIL, id: PERSONA, nombre: "Quien Reporta" }],
    },
  });
  const pedidas: Array<{ bucket: string; rutas: string[] }> = [];
  const storage = {
    from: (bucket: string) => ({
      createSignedUrls: async (rutas: string[]) => {
        pedidas.push({ bucket, rutas });
        return {
          data: rutas.map((path) => ({ path, signedUrl: sinFirma.includes(path) ? null : firmada(path) })),
          error: null,
        };
      },
    }),
  };
  const { default: Pagina } = await cargarReal<{ default: () => Promise<unknown> }>(
    "app/admin/moderation/community-posts/page.tsx",
    {
      aislarEntrada: {
        reales: [
          "@vicino/shared",
          "@/lib/auth/require-admin-or-moderator-page",
          "@/lib/admin/reporteros",
          "@/lib/comunidades/media",
        ],
      },
      stubs: {
        "@sentry/nextjs": sentryEspia(),
        "@/lib/supabase/server": { createClient: async () => sesion.cliente },
        "@/lib/supabase/admin": { createAdminClient: () => ({ storage }) },
        "../report-row-actions": { ReportRowActions: () => null },
        // La pagina lo consulta cuando entre el PR 236. Aqui no se prueba.
        "@/lib/admin/seguridad-infantil": { reportadosPorSeguridadInfantil: async () => new Set() },
      },
    },
  );
  const arbol = await Pagina();
  return {
    arbol,
    texto: textoDe(arbol),
    fotos: buscarElementos(arbol, "img").map((img) => img.props?.src),
    pedidas,
    consulta: new URL(
      sesion.peticiones.find(({ recurso }) => recurso === "community_posts")?.url ?? "https://nada.invalid",
    ).searchParams,
  };
}

test("quien modera ve las fotos de lo reportado, y puede abrirlas completas", async () => {
  const { arbol, texto, fotos, consulta } = await pintarCola();
  assert.match(texto, /Texto de la publicacion/);
  assert.deepEqual(fotos, [firmada(ruta("a")), firmada(ruta("b"))]);
  const enlaces = buscarElementos(arbol, "a").map((a) => [a.props?.href, a.props?.target]);
  assert.deepEqual(enlaces, [
    [firmada(ruta("a")), "_blank"],
    [firmada(ruta("b")), "_blank"],
  ]);
  assert.match(consulta.get("select") ?? "", /\bimagenes\b/);
});

test("una publicacion que solo lleva fotos no llega en blanco", async () => {
  const { arbol, fotos } = await pintarCola({ publicaciones: [{ ...FILA, cuerpo: "" }] });
  assert.equal(fotos.length, 2);
  const vacios = buscarElementos(arbol, "p").filter((p) => textoDe(p).trim() === "");
  assert.equal(vacios.length, 0, "queda un parrafo vacio donde iria el texto");
});

test("una foto que no se puede firmar se dice: quien modera sabe que existe", async () => {
  const { texto, fotos } = await pintarCola({ sinFirma: [ruta("b")] });
  assert.deepEqual(fotos, [firmada(ruta("a"))]);
  assert.equal(texto.match(/Foto no disponible/g)?.length, 1);
});

test("firma en una sola peticion, y solo las fotos de lo reportado", async () => {
  const comentario = { ...FILA, id: COMENTARIO, parent_post_id: PUBLICACION, imagenes: [ruta("c")] };
  const { fotos, pedidas, consulta } = await pintarCola({
    reportes: [REPORTE, { ...REPORTE, id: "00000000-0000-4000-8000-000000000007", target_id: COMENTARIO }],
    publicaciones: [FILA, comentario],
  });
  assert.equal(fotos.length, 3);
  assert.deepEqual(pedidas, [{ bucket: "community-media", rutas: [ruta("a"), ruta("b"), ruta("c")] }]);
  assert.equal(consulta.get("id"), `in.(${PUBLICACION},${COMENTARIO})`);
});

test("sin fotos no se pide ninguna firma ni se anuncia nada", async () => {
  const { texto, fotos, pedidas } = await pintarCola({ publicaciones: [{ ...FILA, imagenes: [] }] });
  assert.deepEqual([fotos, pedidas], [[], []]);
  assert.doesNotMatch(texto, /Foto/);
});
