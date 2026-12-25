/**
 * Las fotos que alguien sube con su reseña solo las veía esa persona: en el perfil y en el
 * panel de quien vende salían las estrellas y el texto, y nada decía que hubiera fotos.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { buscarElementos, cargarReal, sentryEspia } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso } from "../../lib/pruebas/supabase-falso";
import { leerResenas } from "../../lib/perfil/resenas";
import { FotosDeResena } from "./fotos-de-resena";

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase-falso.invalid";
const FOTO = "https://supabase-falso.invalid/storage/v1/object/public/review-media/u1/v1/1-0.jpg";
const RESENA = {
  id: "r1", rating: 5, comentario: null, fotos: [FOTO], respuesta: null, respuesta_fecha: null, created_at: null,
  review_type: "buyer_to_seller", reviewer_id: "u2", profiles: { nombre: "Lupe", foto: null }, products_services: null,
};
const pintar = (fotos: Array<string | null> | null | undefined) => renderToStaticMarkup(FotosDeResena({ fotos }) as ReactElement);

test("enseña cada foto, y nada si no hay", () => {
  assert.equal(pintar([FOTO, FOTO.replace("1-0", "1-1")]).match(/<img/g)?.length, 2);
  for (const ninguna of [null, undefined, []]) assert.equal(pintar(ninguna), "");
});

test("no carga imágenes de otro sitio en la pantalla de quien lee", () => {
  assert.equal(pintar(["https://otro.invalid/storage/v1/object/public/review-media/a.jpg", FOTO.replace("review-media", "otra")]), "");
});

test("un hueco en la lista no tumba la página: la base lo acepta", () => {
  assert.equal(pintar([null, FOTO, null]).match(/<img/g)?.length, 1);
  assert.equal(pintar([null]), "");
});

test("al tocar una foto crece en su sitio, y al volver a tocarla se encoge", async () => {
  const pintor = pintorDeCliente();
  const { FotoQueCrece } = await cargarReal<{ FotoQueCrece: (props: object) => unknown }>("components/shared/foto-que-crece.tsx", {
    stubs: { react: pintor.react },
  });
  const pantalla = pintor.montar(FotoQueCrece, { src: FOTO, alt: "Foto 1 de la reseña" });
  const mirar = () => {
    const [boton] = buscarElementos(pantalla.arbol(), "button");
    const [foto] = buscarElementos(pantalla.arbol(), "img");
    return { abierta: boton?.props?.["aria-expanded"], foto: String(foto?.props?.className), tocar: boton?.props?.onClick as () => void };
  };
  assert.equal(mirar().abierta, false);
  assert.match(mirar().foto, /h-24 w-24 object-cover/);
  mirar().tocar();
  assert.equal(mirar().abierta, true);
  assert.match(mirar().foto, /w-full object-contain/);
  mirar().tocar();
  assert.equal(mirar().abierta, false);
});

test("en el perfil y en la tienda, la tarjeta de la reseña lleva sus fotos", async () => {
  const Fotos = () => null;
  const { TarjetaDeResena } = await cargarReal<{ TarjetaDeResena: (props: object) => unknown }>("app/(marketplace)/perfil/profile-tabs.tsx", {
    stubs: { "@/components/shared/fotos-de-resena": { FotosDeResena: Fotos } },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/perfil/inicial-de-nombre", "@/lib/cortar-texto"] },
  });
  assert.deepEqual(buscarElementos(TarjetaDeResena({ r: RESENA }), Fotos)[0]?.props?.fotos, [FOTO]);
  // Y lo que contestó quien vende, que solo se leía en la publicación.
  const conRespuesta = textoDe(TarjetaDeResena({ r: { ...RESENA, respuesta: "¡Gracias por venir!" } }));
  assert.match(conRespuesta, /Respuesta del vendedor.*¡Gracias por venir!/);
  assert.doesNotMatch(textoDe(TarjetaDeResena({ r: RESENA })), /Respuesta/);
});

test("la lectura del perfil pide las fotos y la respuesta", async () => {
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: null, tablas: { reviews: [] } });
  await leerResenas(cliente as unknown as Parameters<typeof leerResenas>[0], { persona: "u1", lado: "buyer_to_seller" });
  assert.match(new URL(peticiones[0]!.url).searchParams.get("select") ?? "", /(^|,)fotos,respuesta(,|$)/);
});

test("en «Reseñas» de quien vende, las recibidas y las dejadas llevan sus fotos", async () => {
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: { id: "u1" }, tablas: { reviews: [RESENA], sale_confirmations: [] } });
  const Pestanas = () => null;
  const { default: Pagina } = await cargarReal<{ default: () => Promise<unknown> }>("app/seller/reviews/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": { createClient: async () => cliente },
      "./review-tabs": { ReviewTabs: Pestanas },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/catalogo/estado-consulta"] },
  });
  const props = buscarElementos(await Pagina(), Pestanas)[0]!.props!;
  const pedidas = peticiones.filter(({ recurso }) => recurso === "reviews").map(({ url }) => new URL(url).searchParams.get("select") ?? "");
  assert.equal(pedidas.filter((columnas) => /(^|,)fotos(,|$)/.test(columnas)).length, 2);

  const Fotos = () => null;
  const pintor = pintorDeCliente();
  const { ReviewTabs } = await cargarReal<{ ReviewTabs: (props: object) => unknown }>("app/seller/reviews/review-tabs.tsx", {
    stubs: { react: pintor.react, "@/components/shared/fotos-de-resena": { FotosDeResena: Fotos } },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/utils", "@/lib/historial/titulo-acordado"] },
  });
  const pantalla = pintor.montar(ReviewTabs, props);
  for (const pestana of ["Recibidas1", "Dejadas1"]) {
    await pantalla.tocar(pestana);
    assert.deepEqual(buscarElementos(pantalla.arbol(), Fotos)[0]?.props?.fotos, [FOTO], pestana);
  }
});
