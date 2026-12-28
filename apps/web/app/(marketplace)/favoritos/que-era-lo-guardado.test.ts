/**
 * Lo guardado que ya no se puede ver decía siempre «Publicación no disponible», y debajo «Usuario»: no había forma de
 * saber cuál era. Aquí corren la página y la tarjeta reales.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

const ANA = "30000000-0000-4000-8000-000000000001";
const guardado = (id: string, publicacion: Fila | null = null): Fila => ({ id: `f-${id}`, producto_id: id, products_services: publicacion });
const A_LA_VISTA = guardado("silla", {
  id: "silla", titulo: "Silla", precio: 40, imagen_principal: null, categoria: "hogar", slug: "silla", precio_negociable: false,
  modo_precio: null, estatus: "disponible", is_hidden: false, profiles: { nombre: "Beto", es_vendedor: true }, product_categories: [],
});
const contesta = (...filas: Fila[]): RespuestaFalsa => ({ status: 200, body: filas });

/** Abre Favoritos. Sin `queEran`, la base todavía no tiene la función. */
async function abrir(favoritos: Fila[], queEran?: RespuestaFalsa) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: ANA }, tablas: { favorites: favoritos }, rpc: queEran && { titulos_de_mis_guardados: () => queEran },
  });
  const sentry = sentryEspia();
  const { default: Favoritos } = await cargarReal<{ default: () => Promise<React.ReactElement> }>("app/(marketplace)/favoritos/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/components/layout/favorites-provider": { useFavorites: () => ({ setFavorite: () => undefined }) },
      "@/components/product/product-card": { ProductCard: ({ titulo }: { titulo: string }) => titulo },
      "next/image": { default: () => null },
      "next/navigation": { redirect: (destino: string) => assert.fail(`no debería redirigir a ${destino}`) },
    },
    aislarEntrada: {
      reales: ["@vicino/shared", "@/lib/catalogo/estado-consulta", "@/lib/precio/leer-unidades", "./clasificar-favorito", "./que-era-lo-guardado", "./favorito-inactivo-card"],
    },
  });
  const html = renderToStaticMarkup(await Favoritos());
  const [, ...tarjetas] = html.split('role="region"');
  return {
    html, sentry,
    /** De cada tarjeta que ya no se abre: cómo se anuncia, y los renglones de abajo. */
    tarjetas: tarjetas.map((tarjeta) => [
      /aria-label="([^"]+)"/.exec(tarjeta)?.[1],
      ...[...tarjeta.matchAll(/<(?:h3|p)\b[^>]*>([^<]+)</g)].map(([, renglon]) => renglon),
    ]),
    preguntas: peticiones.filter(({ recurso }) => recurso === "rpc/titulos_de_mis_guardados").length,
  };
}

const COMO_ANTES = ["Publicación (No disponible)", "Publicación no disponible", "Ahora no se puede ver"];

test("en pausa, agotada o eliminada: dice cuál era y qué pasó; la que la base no nombra se queda sin título", async () => {
  const { tarjetas, html, preguntas } = await abrir([guardado("mesa"), A_LA_VISTA, guardado("pan"), guardado("corte"), guardado("otra")], contesta(
    { id: "mesa", titulo: "Mesa de pino", motivo: "pausado" }, { id: "pan", titulo: "Pan de muerto", motivo: "agotado" }, { id: "corte", titulo: "Corte de pelo", motivo: "eliminado" },
  ));
  assert.deepEqual(tarjetas, [
    ["Mesa de pino (Pausado)", "Mesa de pino", "En pausa, puede volver"],
    ["Pan de muerto (Agotado)", "Pan de muerto", "Se agotó"],
    ["Corte de pelo (No disponible)", "Corte de pelo", "Ya no está publicado"],
    COMO_ANTES,
  ]);
  assert.equal(preguntas, 1, "una sola pregunta por todas");
  assert.doesNotMatch(html, /Usuario/, "sin saber quién la publicó no se inventa un nombre");
});

test("si todo lo guardado se puede ver, no pregunta nada", async () => {
  const { tarjetas, preguntas } = await abrir([A_LA_VISTA], contesta());
  assert.deepEqual([tarjetas, preguntas], [[], 0]);
});

test("si la base todavía no tiene la función, la pantalla se queda como estaba y nadie recibe un aviso", async () => {
  const { tarjetas, sentry, html } = await abrir([A_LA_VISTA, guardado("mesa")]);
  assert.deepEqual(tarjetas, [COMO_ANTES]);
  assert.match(html, /Silla/);
  assert.deepEqual(sentry.captureException.llamadas, []);
});

test("si no se pudo preguntar, lo guardado sale igual y queda anotado", async () => {
  const { tarjetas, sentry, html } = await abrir([A_LA_VISTA, guardado("mesa")], { status: 503, body: { code: "PGRST000", message: "sin conexion con la base" } });
  assert.deepEqual(tarjetas, [COMO_ANTES]);
  assert.match(html, /Silla/);
  assert.equal(sentry.captureException.llamadas.length, 1);
});

test("un motivo que esta versión no conoce no se inventa: queda el título", async () => {
  const { tarjetas } = await abrir([guardado("mesa")], contesta({ id: "mesa", titulo: "Mesa de pino", motivo: "archivado" }));
  assert.deepEqual(tarjetas, [["Mesa de pino (No disponible)", "Mesa de pino", "Ahora no se puede ver"]]);
});

test("quien vende y guardó algo suyo ve que está agotado, no solo que no está", async () => {
  const suya = { ...(A_LA_VISTA.products_services as Fila), estatus: "agotado" };
  const { tarjetas, preguntas } = await abrir([guardado("silla", suya)], contesta());
  assert.deepEqual(tarjetas, [["Silla (Agotado)", "Silla", "Beto", "Se agotó"]]);
  assert.equal(preguntas, 0);
});
