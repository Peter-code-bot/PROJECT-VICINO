/**
 * El diseño de la galería lo guarda el servidor: solo acomoda las fotos que la publicación de esa persona ya tiene, y no
 * escribe encima si cambiaron desde que se abrió.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, errorNoEsUnaFila, type OpcionesSupabaseFalso } from "../../../lib/pruebas/supabase-falso";

const UID = "00000000-0000-4000-8000-000000000001";
const PID = "00000000-0000-4000-8000-0000000000aa";
const CUANDO = "2026-12-28T10:00:00.123456+00:00";
const [UNO, DOS, TRES] = ["uno", "dos", "tres"].map((foto) => `https://proyecto.invalid/storage/v1/object/public/product-media/${UID}/${foto}.jpg`) as [string, string, string];
const TAMANOS = [{ colSpan: 3, rowSpan: 2 }, { colSpan: 1, rowSpan: 1 }];
const PEDIDO = { id: PID, fotos: [DOS, UNO], antes: [UNO, DOS], tamanos: TAMANOS };
const CAMBIO = { error: "Las fotos de esta publicación cambiaron en otra pestaña o teléfono. Recarga la página para acomodarlas como están ahora." };
const NO_SE_GUARDO = { error: "No se pudo guardar el diseño de la galería. Intenta de nuevo." };

interface Caso {
  /** Las fotos que tiene la publicación. null: no hay ninguna de esta persona con ese id. */
  guardadas?: string[] | null;
  pedido?: object;
  sinSesion?: boolean;
  alPedir?: OpcionesSupabaseFalso["alPedir"];
  /** Lo que contesta la copia de la galería. Sin nada, quedó. */
  copia?: { status: number; body: unknown };
}

async function guardar({ guardadas = [UNO, DOS], pedido = {}, sinSesion = false, alPedir, copia = { status: 204, body: undefined } }: Caso = {}) {
  const revalidadas: string[] = [];
  const sentry = sentryEspia();
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: sinSesion ? null : { id: UID },
    tablas: { products_services: guardadas ? [{ id: PID, galeria_imagenes: guardadas, updated_at: CUANDO }] : [] },
    alPedir,
    rpc: { copiar_galeria_de_publicacion: () => copia },
  });
  const { guardarDisenoDeGaleria } = await cargarReal<{ guardarDisenoDeGaleria: (pedido: object) => Promise<object> }>("app/(marketplace)/vender/guardar-galeria.ts", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
      "@/lib/revalidate-session": { revalidatePath: async (ruta: string) => { revalidadas.push(ruta); } },
      "@sentry/nextjs": sentry,
    },
  });
  const fin = await guardarDisenoDeGaleria({ ...PEDIDO, ...pedido });
  return {
    fin, revalidadas,
    avisos: sentry.captureException.llamadas.length,
    copias: peticiones.filter(({ recurso }) => recurso.includes("copiar_galeria_de_publicacion")).map(({ cuerpo }) => cuerpo),
    escrituras: peticiones.filter(({ metodo }) => metodo === "PATCH")
      .map(({ url, cuerpo }) => ({ filtros: Object.fromEntries(new URL(url).searchParams), cuerpo })),
    lecturas: peticiones.filter(({ metodo, recurso }) => metodo === "GET" && recurso === "products_services").map(({ url }) => Object.fromEntries(new URL(url).searchParams)),
  };
}

test("guarda el orden, los tamaños y la portada de una publicación propia que no haya cambiado", async () => {
  const { fin, escrituras, lecturas, revalidadas } = await guardar();
  assert.deepEqual(fin, {});
  const propia = { id: `eq.${PID}`, creador_id: `eq.${UID}`, estatus: "neq.eliminado" };
  assert.deepEqual(lecturas, [{ select: "galeria_imagenes,updated_at", ...propia }]);
  assert.deepEqual(escrituras, [{
    filtros: { ...propia, updated_at: `eq.${CUANDO}`, select: "id" },
    cuerpo: { gallery_sizes: TAMANOS, galeria_imagenes: [DOS, UNO], imagen_principal: DOS },
  }]);
  assert.deepEqual(revalidadas, ["/perfil", "/", "/seller/listings"]);
});

test("solo contesta por la publicación de quien la pide, y con su sesión abierta", async () => {
  for (const caso of [{ guardadas: null }, { sinSesion: true }]) {
    const { fin, escrituras, lecturas } = await guardar(caso);
    assert.match((fin as { error: string }).error, caso.sinSesion ? /^Tu sesión se cerró/ : /ya no está disponible/);
    assert.deepEqual([escrituras, lecturas.length], [[], caso.sinSesion ? 0 : 1]);
  }
});

test("solo acomoda las fotos que ya tiene: ni una más, ni una menos, ni repetida", async () => {
  for (const fotos of [[DOS, UNO, TRES], [DOS], [DOS, DOS], [TRES, UNO]]) {
    const { fin, escrituras } = await guardar({ pedido: { fotos } });
    assert.deepEqual([fin, escrituras], [NO_SE_GUARDO, []]);
  }
});

test("si las fotos cambiaron desde que se abrió, avisa y no escribe encima", async () => {
  for (const guardadas of [[UNO, DOS, TRES], [UNO], [TRES, UNO, DOS]]) {
    const { fin, escrituras } = await guardar({ guardadas });
    assert.deepEqual([fin, escrituras], [CAMBIO, []]);
  }
  // Las mismas fotos en otro orden: alguien las acomodó.
  const { fin } = await guardar({ guardadas: [DOS, TRES, UNO], pedido: { antes: [UNO, DOS, TRES], fotos: [TRES, DOS, UNO] } });
  assert.deepEqual(fin, CAMBIO);
  // Y si cambian entre que se lee y se escribe, tampoco.
  const enMedio = await guardar({ alPedir: ({ metodo }) => (metodo === "PATCH" ? { status: 406, body: errorNoEsUnaFila(0) } : undefined) });
  assert.deepEqual([enMedio.fin, enMedio.revalidadas], [CAMBIO, []]);
});

test("la copia de la galería queda en el orden nuevo; si falla, el diseño ya está guardado", async () => {
  const bien = await guardar();
  assert.deepEqual([bien.fin, bien.copias, bien.avisos], [{}, [{ p_publicacion: PID }], 0]);
  const sinEscribir = await guardar({ guardadas: [TRES, UNO] });
  assert.deepEqual([sinEscribir.fin, sinEscribir.copias], [CAMBIO, []]);
  // Sin la función en la base no hay nada que apuntar: la copia se pone al día la próxima vez que se edite.
  for (const [copia, avisos] of [
    [{ status: 404, body: { code: "PGRST202", message: "no está" } }, 0], [{ status: 500, body: { code: "57014", message: "canceling statement" } }, 1],
  ] as const) {
    const mal = await guardar({ copia });
    assert.deepEqual([mal.fin, mal.avisos, mal.revalidadas.length], [{}, avisos, 3]);
  }
});

test("el segundo toque de un guardado que sí había quedado sale bien", async () => {
  const { fin, escrituras } = await guardar({ guardadas: [DOS, UNO] });
  assert.deepEqual([fin, escrituras.length], [{}, 1]);
});

test("un tamaño que no existe o un pedido mal hecho no llega a la base", async () => {
  for (const pedido of [{ tamanos: [{ colSpan: 99, rowSpan: 1 }] }, { id: "otra" }, { fotos: [] }, { fotos: "x" }, { tamanos: Array(11).fill(TAMANOS[1]) }]) {
    const { fin, escrituras, lecturas } = await guardar({ pedido });
    assert.deepEqual([fin, escrituras, lecturas], [NO_SE_GUARDO, [], []]);
  }
});

test("un tamaño guardado de los de antes no impide acomodar", async () => {
  assert.deepEqual((await guardar({ pedido: { tamanos: [{ colSpan: 4, rowSpan: 3 }, { colSpan: 1, rowSpan: 1 }] } })).fin, {});
});

test("si la base falla, se dice y queda apuntado", async () => {
  for (const metodo of ["GET", "PATCH"]) {
    const { fin, avisos } = await guardar({ alPedir: (peticion) => (peticion.metodo === metodo && peticion.recurso === "products_services" ? { status: 500, body: { code: "57014", message: "canceling statement" } } : undefined) });
    assert.deepEqual([fin, avisos], [NO_SE_GUARDO, 1]);
  }
});
