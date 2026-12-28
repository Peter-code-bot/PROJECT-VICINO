/**
 * Un texto largo se corta sin dejar medio emoji.
 *
 * La descripción que sale al compartir una ficha y las etiquetas de reportar
 * cortaban con slice, que cuenta unidades UTF-16. Un emoji ocupa varias: si el
 * límite caía dentro, el texto terminaba en «�». En un campo es peor: la base no
 * admite medio emoji y lo que se escribió no se puede mandar.
 *
 * Aquí corren la página y las pantallas reales, que es donde se ve el corte.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { COMMUNITY_POST_MAX } from "@vicino/shared";
import { cortarTexto } from "./cortar-texto";
import { buscarElementos, buscarPorProp, cargarReal, sentryEspia, WEB } from "./pruebas/cargar-real";
import { pintorDeCliente } from "./pruebas/pintar-cliente";
import { crearSupabaseFalso } from "./pruebas/supabase-falso";

const letras = (cuantas: number) => "a".repeat(cuantas);
/** Emojis de varias piezas: partidos no dan «�», dan otro dibujo o una letra suelta. */
const DE_VARIAS_PIEZAS = { familia: "👨‍👩‍👧‍👦", bandera: "🇲🇽", "tono de piel": "👍🏽", "oficio con tono": "👩🏽‍🍳" };

interface Metadatos {
  description?: unknown;
  openGraph?: { description?: unknown };
}
type Ficha = { generateMetadata(props: { params: Promise<{ categoria: string; slug: string }> }): Promise<Metadatos> };

let descripcion: string | null = null;
const ficha = cargarReal<Ficha>("app/(marketplace)/[categoria]/[slug]/page.tsx", {
  stubs: {
    "next/navigation": {},
    "@sentry/nextjs": sentryEspia(),
    "@/lib/supabase/server": {
      createClient: async () =>
        crearSupabaseFalso({
          usuario: { id: "u1" },
          tablas: {
            products_services: [
              { titulo: "Pan", slug: "pan", categoria: "comida", descripcion, imagen_principal: null, galeria_imagenes: null, product_categories: [] },
            ],
          },
        }).cliente,
    },
  },
  aislarEntrada: {
    reales: [
      "react", "@vicino/shared", "@/lib/navigation/ruta-de-ficha", "@/lib/auth/acceso-invitado",
      "@/lib/og-image", "@/lib/cortar-texto",
    ],
  },
});

/** Las dos descripciones que la ficha pone en el <head>: la del buscador y la de la vista previa del enlace. */
async function alCompartir(texto: string | null): Promise<{ buscador: unknown; enlace: unknown }> {
  descripcion = texto;
  const { generateMetadata } = await ficha;
  const datos = await generateMetadata({ params: Promise.resolve({ categoria: "comida", slug: "pan" }) });
  assert.ok(datos.openGraph, "la ficha manda vista previa");
  return { buscador: datos.description, enlace: datos.openGraph.description };
}
const lasDos = (texto: string | undefined) => ({ buscador: texto, enlace: texto });

test("al compartir una ficha, un emoji en el borde de los 160 sale entero o no sale", async () => {
  assert.deepEqual(await alCompartir(`${letras(159)}😀 recién hecho`), lasDos(letras(159)));
  assert.deepEqual(await alCompartir(`${letras(158)}😀 recién hecho`), lasDos(`${letras(158)}😀`));
});

for (const [nombre, emoji] of Object.entries(DE_VARIAS_PIEZAS)) {
  test(`al compartir una ficha, tampoco se parte un emoji de varias piezas: ${nombre}`, async () => {
    assert.deepEqual(await alCompartir(`${letras(158)}${emoji} recién hecho`), lasDos(letras(158)));
  });
}

test("al compartir una ficha, el corte no deja un espacio colgando", async () => {
  assert.deepEqual(await alCompartir(`${letras(158)} 😀 recién hecho`), lasDos(letras(158)));
});

test("una descripción corta, vacía o nula se comparte igual que antes", async () => {
  for (const texto of ["Pan de elote 🌽 recién hecho. ", `${letras(158)}😀`, ""]) {
    assert.deepEqual(await alCompartir(texto), lasDos(texto));
  }
  assert.deepEqual(await alCompartir(null), lasDos(undefined));
});

type Componente = (props: object) => unknown;

/** Carga una pantalla de cliente: ella es la real y sus piezas no pintan nada. */
async function pantalla(archivo: string, stubs: Record<string, object> = {}) {
  const pintor = pintorDeCliente();
  const modulo = await cargarReal<Record<string, Componente>>(archivo, {
    stubs: { react: { ...pintor.react, useMemo: (crear: () => unknown) => crear() }, ...stubs },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/cortar-texto"] },
  });
  return {
    montar: (nombre: string, props: object) => {
      const componente = modulo[nombre];
      assert.ok(componente, `${archivo} exporta ${nombre}`);
      return pintor.montar(componente, props);
    },
    montarElemento: (elemento: unknown) => {
      const { type, props } = elemento as { type: Componente; props: object };
      return pintor.montar(type, props);
    },
  };
}

function etiqueta(arbol: unknown, tipo: "review" | "community_post"): unknown {
  const [reporte] = buscarPorProp(arbol, "targetType", tipo);
  assert.ok(reporte, "se puede reportar");
  return reporte.targetLabel;
}

const DE_ANA = { author_id: "ana", author_nombre: "Ana", author_foto: "", created_at: "2026-12-22T08:00:00Z" };
const RESENA_DE_ANA = {
  id: "r1", reviewer_id: "ana", rating: 5, review_type: "buyer_to_seller", created_at: null,
  profiles: { nombre: "Ana" }, products_services: null,
};

async function resenaDelPerfil(comentario: string | null): Promise<unknown> {
  const { montar } = await pantalla("app/(marketplace)/perfil/profile-tabs.tsx");
  const tarjeta = montar("TarjetaDeResena", { r: { ...RESENA_DE_ANA, comentario }, currentUserId: "yo" });
  return etiqueta(tarjeta.arbol(), "review");
}

async function resenaDelLocal(comentario: string | null): Promise<unknown> {
  const { montar, montarElemento } = await pantalla("components/product/product-reviews-drawer.tsx");
  const cajon = montar("ProductReviewsDrawer", {
    open: true, onClose: () => {}, reviews: [{ ...RESENA_DE_ANA, comentario }], averageRating: 5, reviewsCount: 1,
    sellerName: "Beto", sellerAvatar: null, currentUserId: "yo", currentProductId: "p1",
  });
  return etiqueta(montarElemento(cajon.arbol()).arbol(), "review");
}

async function publicacion(cuerpo: string): Promise<unknown> {
  const { montar } = await pantalla("components/comunidades/post-card.tsx", {
    "@/hooks/use-optimistic-mutation": { useOptimisticMutation: () => ({ isPending: false }) },
    "@/lib/comunidades/media": { leerImagenes: () => [] },
  });
  const tarjeta = montar("PostCard", { post: { id: "p1", community_id: "c1", cuerpo, ...DE_ANA }, currentUserId: "yo" });
  return etiqueta(tarjeta.arbol(), "community_post");
}

async function comentario(cuerpo: string): Promise<unknown> {
  const { montar } = await pantalla("components/comunidades/hilo-publicacion.tsx", {
    "next/navigation": { useRouter: () => ({}) },
    "@/hooks/use-infinite-cursor": {
      useInfiniteCursor: ({ initialItems }: { initialItems: unknown[] }) => ({ items: initialItems }),
    },
  });
  const hilo = montar("HiloPublicacion", {
    post: { id: "p1", community_id: "c1", ...DE_ANA }, comentarios: [{ id: "k1", cuerpo, ...DE_ANA }], cursor: null,
    currentUser: { id: "yo", nombre: "Yo", foto: null }, puedoComentar: false, puedoModerar: false,
  });
  await hilo.tocar("Reportar");
  return etiqueta(hilo.arbol(), "community_post");
}

for (const [lugar, etiquetaCon] of Object.entries({
  "una reseña del perfil": resenaDelPerfil,
  "una reseña del local": resenaDelLocal,
  "una publicación": publicacion,
  "un comentario": comentario,
})) {
  test(`al reportar ${lugar}, la etiqueta no termina en medio emoji`, async () => {
    assert.equal(await etiquetaCon(`${letras(59)}😀 y sigue`), letras(59));
    assert.equal(await etiquetaCon(`${letras(58)}🇲🇽 y sigue`), letras(58));
    assert.equal(await etiquetaCon("Llegó tarde 😀 "), "Llegó tarde 😀 ");
  });
}

test("al reportar algo sin texto, la etiqueta dice qué es, como antes", async () => {
  assert.equal(await resenaDelPerfil(null), "Reseña de Ana");
  assert.equal(await resenaDelLocal(null), "Reseña de Ana");
  assert.equal(await publicacion(" "), "Publicación con imágenes");
});

test("la reseña que se adelanta en la ficha no termina en medio emoji", async () => {
  const { montar } = await pantalla("components/product/reviews-summary.tsx");
  const adelanto = (comentario: string) => {
    const resumen = montar("ReviewsSummary", {
      reviews: [{ ...RESENA_DE_ANA, comentario }], onOpenReviews: () => {},
      summary: { count: 1, average: 5, buckets: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 1 } },
    });
    return buscarElementos(resumen.arbol(), "p").at(-1)?.props?.children;
  };
  assert.equal(adelanto(`${letras(139)}😀 y sigue`), `${letras(139)}...`);
  assert.equal(adelanto(`${letras(138)} 🇲🇽 y sigue`), `${letras(138)}...`);
  assert.equal(adelanto("Muy rico 😀"), "Muy rico 😀");
});

test("al pegar un texto largo en un reporte, lo que queda no termina en medio emoji", async () => {
  const { montar } = await pantalla("components/moderation/report-modal.tsx");
  const reporte = montar("ReportModal", { open: true, onClose: () => {}, targetType: "listing", targetId: "p1" });
  const campo = () => buscarElementos(reporte.arbol(), "textarea")[0]?.props as { value: string; onChange(e: object): void };
  const quedaAl = (value: string) => {
    campo().onChange({ target: { value } });
    return campo().value;
  };
  assert.equal(quedaAl(`${letras(499)}😀 y sigue`), letras(499));
  assert.equal(quedaAl(`${letras(498)}😀 y sigue`), `${letras(498)}😀`);
  assert.equal(quedaAl("Me cobró dos veces 😡 "), "Me cobró dos veces 😡 ", "mientras se escribe no se toca nada");
});

test("al pegar un texto largo en el muro, lo que queda no termina en medio emoji", async () => {
  const { montar } = await pantalla("components/comunidades/post-composer.tsx");
  const cuadro = montar("PostComposer", { placeholder: "Comparte algo", communityId: "c1", autorId: "yo", autor: { nombre: "Yo", foto: null }, onEnviar: async () => null });
  const campo = () => buscarElementos(cuadro.arbol(), "textarea")[0]?.props as { value: string; onChange(e: object): void };
  campo().onChange({ target: { value: `${letras(COMMUNITY_POST_MAX - 1)}😀 y sigue` } });
  assert.equal(campo().value, letras(COMMUNITY_POST_MAX - 1));
});

/** Cortar a mano lo que alguien escribe o escribió. «slice(0, 5)» es la hora de un evento. */
const A_MANO = [
  /\.target\.value\.slice\(0, (?!5\))/,
  /\.(?:texto|cuerpo|comentario|descripcion|mensaje|motivo)(?:\.trim\(\))?\.slice\(0,/,
];

test("ninguna pantalla corta a mano lo que alguien escribe", () => {
  const cortes = ["app", "components"]
    .flatMap((carpeta) => readdirSync(path.join(WEB, carpeta), { recursive: true, encoding: "utf8" })
      .map((ruta) => `${carpeta}/${ruta.replaceAll("\\", "/")}`))
    .filter((ruta) => ruta.endsWith(".tsx") && !ruta.endsWith(".test.tsx"))
    .flatMap((ruta) => readFileSync(path.join(WEB, ruta), "utf8").split("\n")
      .flatMap((linea, i) => (A_MANO.some((forma) => forma.test(linea)) ? [`${ruta}:${i + 1}`] : [])));
  assert.deepEqual(cortes, [], "usa cortarTexto()");
});

test("un carácter se queda entero o se va entero, caiga donde caiga el límite", () => {
  for (const [nombre, caracter] of Object.entries({ simple: "😀", "acento suelto": "e\u0301", ...DE_VARIAS_PIEZAS })) {
    const texto = `pan${caracter}dulce`;
    const cabe = 3 + caracter.length;
    for (let max = 3; max < cabe; max += 1) assert.equal(cortarTexto(texto, max), "pan", `${nombre}, a los ${max}`);
    assert.equal(cortarTexto(texto, cabe), `pan${caracter}`, nombre);
  }
});

test("el espacio del final solo se quita al cortar", () => {
  assert.equal(cortarTexto("pan dulce de elote", 10), "pan dulce");
  assert.equal(cortarTexto("pan\n\nde elote", 5), "pan");
  assert.equal(cortarTexto("pan dulce ", 10), "pan dulce ");
});

test("el separador de caracteres se crea en el primer corte y ya no se repite", async () => {
  let creados = 0;
  class Segmenter extends Intl.Segmenter {
    constructor(...opciones: ConstructorParameters<typeof Intl.Segmenter>) {
      super(...opciones);
      creados += 1;
    }
  }
  const { cortarTexto: cortar } = await cargarReal<typeof import("./cortar-texto")>("lib/cortar-texto.ts", { globales: { Intl: { Segmenter } } });
  assert.equal(cortar("pan", 4), "pan");
  assert.equal(creados, 0, "abrir la pantalla, o no cortar nada, no lo crea");
  assert.deepEqual(["pan😀dulce", "pan🇲🇽dulce", "pan de elote"].map((texto) => cortar(texto, 4)), ["pan", "pan", "pan"]);
  assert.equal(creados, 1);
});

test("un navegador sin Intl.Segmenter no se cae y tampoco deja medio emoji", async () => {
  const sinSegmenter = await cargarReal<typeof import("./cortar-texto")>("lib/cortar-texto.ts", { globales: { Intl: {} } });
  assert.equal(sinSegmenter.cortarTexto("pan😀dulce", 4), "pan");
  assert.equal(sinSegmenter.cortarTexto("pan😀dulce", 5), "pan😀");
  assert.equal(sinSegmenter.cortarTexto("pan de elote", 4), "pan");
});
