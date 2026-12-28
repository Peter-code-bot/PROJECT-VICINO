/** En Comunidades, lo que no se pudo leer se dice y se puede reintentar: nunca se ve como que no hay nada. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type OpcionesSupabaseFalso } from "../pruebas/supabase-falso";

const C = "00000000-0000-4000-8000-000000000001";
const P = "00000000-0000-4000-8000-000000000002";
const E = "00000000-0000-4000-8000-000000000003";
const HOY = "2026-12-20T12:00:00Z";
const respuesta = (code: string, status = 500) => ({ status, body: { code, message: "fallo sintetico", details: null, hint: null } });
const CAIDA = respuesta("57014");
const YA_NO_ESTA = respuesta("P0002", 400);
const lista = (body: unknown[]) => () => ({ status: 200, body });
const EVENTO = { id: E, community_id: C, post_id: P, titulo: "Tequio", lugar_nombre: "Parque", foto_path: null, soy_miembro: true, inicia_at: HOY, termina_at: null };
const COMUNIDAD = { id: C, nombre: "Vecinos", disponible: true, soy_miembro: true, mi_rol: "member", es_privada: false };

type Cambios = Pick<OpcionesSupabaseFalso, "rpc" | "errores"> & { sinSesion?: boolean; stubs?: Record<string, object> };
const Hilo = () => null;

async function abrir(ruta: string, params: object, { rpc, errores, sinSesion, stubs }: Cambios) {
  const sentry = sentryEspia();
  const { cliente } = crearSupabaseFalso({
    usuario: sinSesion ? null : { id: "yo" },
    tablas: { profiles: [{ nombre: "Yo", foto: null }], community_posts: [{ id: P, created_at: HOY, community_id: C, parent_post_id: null }] },
    errores,
    rpc: {
      detalle_comunidad: lista([COMUNIDAD]), detalle_evento: lista([EVENTO]), eventos_de_comunidad: lista([]), identidad_organizador: lista([]),
      feed_muro_comunidad: lista([{ id: P, community_id: C, author_id: "ana", cuerpo: "Tequio", created_at: HOY }]),
      comentarios_de_publicacion: lista([]), eventos_de_publicaciones: lista([]), publicaciones_fijadas_de_comunidad: lista([]),
      estado_directorio_comunidad: () => ({ status: 200, body: { aparezco: false, puedo_aparecer: false, total: 0 } }), comercios_de_comunidad: lista([]),
      ...rpc,
    },
  });
  const { default: Pagina } = await cargarReal<{ default: (p: object) => Promise<ReactElement> }>(`app/(marketplace)/comunidades/[id]/${ruta}page.tsx`, {
    stubs: {
      "@sentry/nextjs": sentry,
      "next/headers": { headers: async () => new Headers() },
      "next/navigation": { redirect: (a: string) => assert.fail(`redirigió a ${a}`), notFound: () => assert.fail("404"), useRouter: () => ({ refresh: () => {} }) },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": { enforce: async () => ({ ok: true }), getClientIp: () => "ip" },
      "@/components/comunidades/hilo-publicacion": { HiloPublicacion: Hilo },
      "@/components/comunidades/fallo-de-pagina": { FalloDePagina: ({ error }: { error?: string }) => `[Reintentar] ${error ?? ""}` },
      ...stubs,
    },
    aislarEntrada: {
      reales: ["react", "@vicino/shared", "@/components/comunidades/no-disponible", "@/lib/comunidades/tipos", "@/lib/comunidades/errores", "@/lib/comunidades/group-photo",
        "@/lib/comunidades/eventos/leer-eventos", "@/lib/comunidades/eventos/vista-evento", "@/lib/comunidades/leer-comentarios", "@/lib/comunidades/autores-verificados",
        "@/lib/comunidades/leer-directorio", "@/lib/comunidades/directorio", "@/components/shared/demasiadas-visitas"],
    },
  });
  const arbol = await Pagina({ params: Promise.resolve(params) });
  return {
    texto: renderToStaticMarkup(createElement("div", null, arbol)).replace(/<[^>]+>/g, " "),
    hilo: buscarElementos(arbol, Hilo)[0]?.props,
    reportes: sentry.captureException.llamadas.map(([, contexto]) => (contexto as { tags: { action: string } }).tags.action),
  };
}

const publicacion = (cambios: Cambios) => abrir("publicacion/[postId]/", { id: C, postId: P }, cambios);
const evento = (cambios: Cambios) => abrir("eventos/[eventId]/", { id: C, eventId: E }, cambios);
const DICE_QUE_NO_EXISTE = /no está disponible|Puede que ya no exista/;

test("una publicación que no se pudo leer no se da por borrada", async () => {
  const lecturas: Array<[string, Cambios]> = [
    ["community_posts@hilo", { errores: { community_posts: CAIDA } }],
    ["detalle_comunidad@hilo", { rpc: { detalle_comunidad: () => CAIDA } }],
    ["feed_muro_comunidad@hilo", { rpc: { feed_muro_comunidad: () => CAIDA } }],
  ];
  for (const [cual, cambios] of lecturas) {
    const { texto, reportes } = await publicacion(cambios);
    assert.match(texto, /\[Reintentar\]/, cual);
    assert.doesNotMatch(texto, DICE_QUE_NO_EXISTE, cual);
    assert.deepEqual(reportes, [cual]);
  }
});

test("la que ya no está lo sigue diciendo, sin ofrecer reintentar", async () => {
  const { texto, reportes } = await publicacion({ rpc: { feed_muro_comunidad: () => YA_NO_ESTA } });
  assert.match(texto, /Esta publicación no está disponible/);
  assert.doesNotMatch(texto, /Reintentar/);
  assert.deepEqual(reportes, []);
});

test("si los comentarios no llegan, el hilo se abre y lo sabe", async () => {
  const caidos: Cambios = { rpc: { comentarios_de_publicacion: () => CAIDA } };
  for (const abrirla of [publicacion, evento]) {
    assert.equal((await abrirla(caidos)).hilo?.falloComentarios, true);
    assert.equal((await abrirla({})).hilo?.falloComentarios, false);
  }
});

test("en un evento cuyo hilo no se pudo leer se dice que faltan los comentarios", async () => {
  for (const cambios of [{ errores: { community_posts: CAIDA } }, { rpc: { feed_muro_comunidad: () => CAIDA } }]) {
    const { texto, hilo } = await evento(cambios);
    assert.equal(hilo, undefined);
    assert.match(texto, /\[Reintentar\] No pudimos cargar los comentarios/);
  }
  assert.doesNotMatch((await evento({ rpc: { feed_muro_comunidad: () => YA_NO_ESTA } })).texto, /Reintentar/);
});

test("las páginas de una comunidad ofrecen reintentar solo si fue un fallo", async () => {
  const paginas: Array<[string, object, string]> = [
    ["", { id: C }, "detalle_comunidad"], ["comercios/", { id: C }, "detalle_comunidad"], ["eventos/", { id: C }, "detalle_comunidad"],
    ["administrar/", { id: C }, "detalle_comunidad"], ["eventos/[eventId]/", { id: C, eventId: E }, "detalle_evento"],
  ];
  for (const [ruta, params, rpc] of paginas) {
    const caida = (await abrir(ruta, params, { rpc: { [rpc]: () => CAIDA } })).texto;
    assert.match(caida, /\[Reintentar\]/, ruta);
    assert.doesNotMatch(caida, DICE_QUE_NO_EXISTE, ruta);
    const noEsta = (await abrir(ruta, params, { rpc: { [rpc]: () => YA_NO_ESTA } })).texto;
    assert.match(noEsta, DICE_QUE_NO_EXISTE, ruta);
    assert.doesNotMatch(noEsta, /Reintentar/, ruta);
  }
});

test("el muro, los eventos y el directorio que no llegan también se pueden reintentar", async () => {
  for (const [ruta, rpc] of [["", "feed_muro_comunidad"], ["eventos/", "eventos_de_comunidad"], ["comercios/", "comercios_de_comunidad"]] as const) {
    assert.match((await abrir(ruta, { id: C }, { rpc: { [rpc]: () => CAIDA } })).texto, /\[Reintentar\]/, ruta);
  }
});

test("sin sesión, un evento que no se pudo leer también, y al tope de visitas se pide esperar", async () => {
  const fallo = { estado: "error", error: { code: "57014", message: "fallo sintetico" } };
  const sinLeer = await evento({ sinSesion: true, stubs: { "@/lib/comunidades/eventos/leer-evento-publico": { leerEventoPublico: async () => fallo } } });
  assert.match(sinLeer.texto, /\[Reintentar\]/);
  const alTope = await evento({ sinSesion: true, stubs: { "@/lib/rate-limit": { enforce: async () => ({ ok: false, error: "Vas muy rápido." }), getClientIp: () => "ip" } } });
  assert.match(alTope.texto, /muchas visitas desde tu conexión[\s\S]*Reintentar/);
  for (const { texto } of [sinLeer, alTope]) assert.doesNotMatch(texto, DICE_QUE_NO_EXISTE);
});

test("si no se sabe si vende o si es de una universidad, el inicio abre igual y queda reportado", async () => {
  const sentry = sentryEspia();
  const { cliente } = crearSupabaseFalso({ usuario: { id: "yo" }, errores: { profiles: CAIDA } });
  const { getHomeSession } = await cargarReal<{ getHomeSession: (b: object, c: object) => Promise<{ value: { viewerIsVendedor: boolean } }> }>("lib/home-session-data.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "next/headers": { headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/university-data": { getViewerUniversity: async () => { throw new Error("corte"); }, getUniversitySellerIds: async () => [] },
    },
  });
  const { value } = await getHomeSession({ feed: "parati" }, { supabase: cliente, user: { id: "yo" } });
  assert.equal(value.viewerIsVendedor, false);
  const acciones = sentry.captureException.llamadas.map(([, contexto]) => (contexto as { tags: { action: string } }).tags.action);
  assert.deepEqual(acciones.filter((accion) => accion.startsWith("inicio_")), ["inicio_perfil", "inicio_universidad"]);
});

/** Lo que la pestaña «Comunidades» del inicio dice que no llegó, y lo que se reporta. */
async function pestana(caidas: string[]) {
  const sentry = sentryEspia();
  const rpcs = ["feed_comunidades_explorar", "mis_comunidades", "mis_solicitudes_union", "estado_cuota_fundacion"];
  const { cliente } = crearSupabaseFalso({
    usuario: { id: "yo" },
    tablas: { profiles: [{ nombre: "Yo", foto: null }] },
    rpc: Object.fromEntries(rpcs.map((rpc) => [rpc, caidas.includes(rpc) ? () => CAIDA : lista([])])),
  });
  const { getHomeSession } = await cargarReal<{ getHomeSession: (b: object, c: object) => Promise<{ value: { comunidades: { errores: Record<string, string | undefined> } } }> }>("lib/home-session-data.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "next/headers": { headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/university-data": { getViewerUniversity: async () => null, getUniversitySellerIds: async () => [] },
    },
  });
  const { errores } = (await getHomeSession({ feed: "comunidades" }, { supabase: cliente, user: { id: "yo" } })).value.comunidades;
  return {
    faltan: Object.keys(errores).filter((cual) => errores[cual]).sort(),
    reportes: sentry.captureException.llamadas.map(([, contexto]) => (contexto as { tags: { action: string } }).tags.action),
  };
}

test("la pestaña del inicio sabe qué no le llegó, y todo se reporta", async () => {
  assert.deepEqual(await pestana([]), { faltan: [], reportes: [] });
  const todas = ["feed_comunidades_explorar", "mis_comunidades", "mis_solicitudes_union", "estado_cuota_fundacion"];
  assert.deepEqual(await pestana(todas), { faltan: ["mias", "muro", "solicitudes"], reportes: todas });
});
