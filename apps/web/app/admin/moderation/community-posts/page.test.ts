/**
 * Lo que ve cada quien en la cola de publicaciones de comunidad reportadas.
 *
 * El bucket es privado y su regla solo deja leer lo de una comunidad privada a
 * sus miembros, sin excepcion para quien modera: las fotos se firman con el
 * cliente de servidor. Que sin rol no se llega a crear ese cliente lo prueba
 * app/admin/pages-rsc-guards.test.ts.
 *
 * Lo reportado por seguridad infantil lo ve y lo decide un admin, tambien si ya
 * se elimino y se conserva por ese reporte.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal, sentryEspia } from "../../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../../lib/pruebas/supabase-falso";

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

const COMENTARIO_REPORTADO: Fila = {
  ...FILA, id: COMENTARIO, cuerpo: "Texto del comentario", parent_post_id: PUBLICACION, imagenes: [ruta("c")],
};
const DOS_REPORTES = [REPORTE, { ...REPORTE, id: "00000000-0000-4000-8000-000000000007", target_id: COMENTARIO }];
const FALLO: RespuestaFalsa = { status: 500, body: { code: "XX000", message: "fallo sintetico" } };
/** Lo que contesta PostgREST por una columna que la base todavia no tiene. */
const SIN_COLUMNA: RespuestaFalsa = { status: 400, body: { code: "42703", message: "column does not exist" } };

interface Escena {
  rol?: "admin" | "moderator";
  reportes?: Fila[];
  publicaciones?: Fila[];
  sinFirma?: string[];
  /** Lo que se reporto por seguridad infantil. */
  infantiles?: string[];
  /** Eso no se pudo comprobar. */
  sinComprobar?: boolean;
  /** De eso, lo que sigue a la vista. */
  aLaVista?: string[] | RespuestaFalsa;
  /** Lo que ya se elimino y se conserva. */
  conservadas?: string[] | RespuestaFalsa;
}

const filas = (ids: string[] | RespuestaFalsa): RespuestaFalsa =>
  Array.isArray(ids) ? { status: 200, body: ids.map((id) => ({ id })) } : ids;
const parametros = ({ url }: { url: string }) => new URL(url).searchParams;

async function pintarCola({
  rol = "moderator",
  reportes = [REPORTE],
  publicaciones = [FILA],
  sinFirma = [],
  infantiles = [],
  sinComprobar = false,
  aLaVista = [],
  conservadas = [],
}: Escena = {}) {
  const sesion = crearSupabaseFalso({
    usuario: { id: MODERADOR },
    tablas: {
      user_roles: [{ role: rol }],
      reports: reportes,
      profiles: [{ ...PERFIL, id: PERSONA, nombre: "Quien Reporta" }],
    },
    alPedir: (peticion) => {
      if (peticion.recurso !== "community_posts") return undefined;
      if (parametros(peticion).get("eliminada_at") === "not.is.null") return filas(conservadas);
      const pedidas = parametros(peticion).get("id") ?? "";
      return { status: 200, body: publicaciones.filter(({ id }) => pedidas.includes(String(id))) };
    },
  });
  const servidor = crearSupabaseFalso({
    usuario: null,
    alPedir: ({ recurso }) => (recurso === "community_posts" ? filas(aLaVista) : undefined),
  });
  const ReportRowActions = () => null;
  const sentry = sentryEspia();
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
          "@/components/admin/aviso-de-fallo",
          "@/lib/auth/require-admin-or-moderator-page",
          "@/lib/admin/publicaciones-conservadas",
          "@/lib/admin/reporteros",
          "@/lib/comunidades/media",
        ],
      },
      stubs: {
        "@sentry/nextjs": sentry,
        "@/lib/supabase/server": { createClient: async () => sesion.cliente },
        "@/lib/supabase/admin": { createAdminClient: () => ({ ...servidor.cliente, storage }) },
        "../report-row-actions": { ReportRowActions },
        // Lo prueba colas-de-contenido.test.ts.
        "@/lib/admin/seguridad-infantil": {
          reportadosPorSeguridadInfantil: async () => new Map(infantiles.map((id) => [id, sinComprobar ? "sin_comprobar" : true])),
        },
      },
    },
  );
  const arbol = await Pagina();
  const lecturas = sesion.peticiones.filter(({ recurso }) => recurso === "community_posts").map(parametros);
  return {
    arbol,
    texto: textoDe(arbol),
    fotos: buscarElementos(arbol, "img").map((img) => img.props?.src),
    pedidas,
    consulta: lecturas.find((consulta) => !consulta.has("eliminada_at")) ?? new URLSearchParams(),
    /** Cuantas veces se pregunto que se conserva. */
    preguntas: lecturas.filter((consulta) => consulta.has("eliminada_at")).length,
    delServidor: servidor.peticiones.filter(({ recurso }) => recurso === "community_posts").map(parametros),
    acciones: buscarElementos(arbol, ReportRowActions).map(({ props }) => props ?? {}),
    avisados: sentry.captureException.llamadas.map(([, contexto]) => (contexto?.tags as { action: string }).action),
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
  const { fotos, pedidas, consulta } = await pintarCola({
    reportes: DOS_REPORTES,
    publicaciones: [FILA, COMENTARIO_REPORTADO],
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

test("lo reportado por seguridad infantil no se le pide, ni se le pinta ni se le firma a quien no es admin", async () => {
  const cola = await pintarCola({
    reportes: DOS_REPORTES,
    publicaciones: [FILA, COMENTARIO_REPORTADO],
    infantiles: [PUBLICACION],
  });
  assert.equal(cola.consulta.get("id"), `in.(${COMENTARIO})`);
  assert.doesNotMatch(cola.texto, /Texto de la publicacion|no encontrada/);
  assert.match(cola.texto, /seguridad infantil[^.]*admin/i);
  assert.match(cola.texto, /Texto del comentario/);
  assert.deepEqual(cola.fotos, [firmada(ruta("c"))]);
  assert.deepEqual(cola.pedidas.flatMap(({ rutas }) => rutas), [ruta("c")]);
  // El servidor solo dice si sigue a la vista.
  assert.deepEqual(cola.delServidor.map((consulta) => [consulta.get("select"), consulta.get("id"), consulta.get("is_hidden")]),
    [["id", `in.(${PUBLICACION})`, "eq.false"]]);
  assert.equal(cola.preguntas, 0);
});

test("si no se pudo comprobar, tampoco se enseña, y se dice eso y no que se reporto por ese motivo", async () => {
  const cola = await pintarCola({ infantiles: [PUBLICACION], sinComprobar: true });
  assert.equal(cola.consulta.size, 0);
  // El motivo lo dice la fila, que recibe «sin_comprobar».
  assert.match(cola.texto, /No se muestra aquí\.$/);
  assert.doesNotMatch(cola.texto, /solo lo ve un admin|no encontrada/);
  assert.deepEqual(cola.acciones.map(({ seguridadInfantil }) => seguridadInfantil), ["sin_comprobar"]);
});

test("si todo es de seguridad infantil, no se lee ninguna publicacion con la sesion de quien no es admin", async () => {
  const { consulta, pedidas, acciones } = await pintarCola({ infantiles: [PUBLICACION] });
  assert.equal(consulta.size, 0);
  assert.deepEqual(pedidas, []);
  assert.equal(acciones.length, 1);
});

test("un admin lo ve completo", async () => {
  const { texto, fotos, delServidor, acciones } = await pintarCola({ rol: "admin", infantiles: [PUBLICACION] });
  assert.match(texto, /Texto de la publicacion/);
  assert.doesNotMatch(texto, /solo lo ve un admin/);
  assert.equal(fotos.length, 2);
  assert.deepEqual(delServidor, []);
  assert.deepEqual(acciones.map(({ targetHidden, seguridadInfantil }) => [targetHidden, seguridadInfantil]), [[true, true]]);
});

test("quien no es admin puede ocultar lo que sigue a la vista; si no se sabe, no", async () => {
  const escena = { reportes: DOS_REPORTES, infantiles: [PUBLICACION, COMENTARIO] };
  const cola = await pintarCola({ ...escena, aLaVista: [COMENTARIO] });
  assert.deepEqual(cola.acciones.map(({ targetHidden }) => targetHidden), [true, false]);
  assert.deepEqual(cola.avisados, []);

  const rota = await pintarCola({ ...escena, aLaVista: FALLO });
  assert.deepEqual(rota.acciones.map(({ targetHidden }) => targetHidden), [true, true]);
  assert.deepEqual(rota.avisados, ["community_posts@a_la_vista"]);
});

test("lo que ya se elimino y se conserva va marcado, y solo eso", async () => {
  const cola = await pintarCola({
    rol: "admin",
    reportes: DOS_REPORTES,
    publicaciones: [FILA, COMENTARIO_REPORTADO],
    infantiles: [PUBLICACION],
    conservadas: [PUBLICACION],
  });
  assert.equal(cola.texto.match(/Ya se eliminó de la comunidad/g)?.length, 1);
  assert.match(cola.texto, /Texto de la publicacion/);
  assert.deepEqual(cola.acciones.map(({ conservada }) => conservada), [true, false]);
});

test("mientras la base no tenga esa columna, no hay ninguna conservada", async () => {
  const cola = await pintarCola({ rol: "admin", conservadas: SIN_COLUMNA });
  assert.match(cola.texto, /Texto de la publicacion/);
  assert.doesNotMatch(cola.texto, /Ya se eliminó/);
  assert.deepEqual(cola.acciones.map(({ conservada }) => conservada), [false]);
  assert.deepEqual(cola.avisados, []);
});

test("si no se puede saber si se conserva, no hay botones: desestimarla podria borrarla", async () => {
  const cola = await pintarCola({ rol: "admin", conservadas: FALLO });
  assert.match(cola.texto, /No se pudo leer la publicación/);
  assert.doesNotMatch(cola.texto, /no encontrada/);
  assert.deepEqual([cola.acciones, cola.pedidas], [[], []]);
  assert.deepEqual(cola.avisados, ["community_posts@conservadas"]);
});
