/**
 * La tarjeta del enlace de una publicacion. WhatsApp no tiene sesion: la ficha
 * lo manda a /login?next=<ficha> y ahi solo encontraba la tarjeta general de
 * VICINO, sin decir que se le estaba compartiendo.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Metadata } from "next";
import * as React from "react";
import { buscarElementos, cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { textoDe } from "../pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../pruebas/supabase-falso";

type Props = { searchParams?: Promise<{ next?: string | string[] }> };
type Pagina = { generateMetadata: (props: Props) => Promise<Metadata>; default: (props: Props) => Promise<unknown> };

const FOTO = "https://base.invalid/storage/v1/object/public/product-media/u1/silla.jpg";
const SILLA: Fila = { titulo: "Silla de madera", descripcion: "Hecha en Cholula, con garantía.", imagen_principal: FOTO, galeria_imagenes: [FOTO] };

const TIENDA = "/vendedor/30000000-0000-4000-8000-000000000001";
const BARRO: Fila = {
  nombre: "Ana López", nombre_negocio: "Barro de Ana", seller_type: "business", es_vendedor: true,
  foto: "https://base.invalid/storage/v1/object/public/avatars/ana.jpg", descripcion_negocio: "Loza hecha a mano.",
};

/** `cache` como en el servidor: con lo mismo, una sola lectura por visita. */
const cache = <T>(leer: (clave: string) => T) => {
  const leidas = new Map<string, T>();
  return (clave: string) => {
    if (!leidas.has(clave)) leidas.set(clave, leer(clave));
    return leidas.get(clave);
  };
};

/** Lo que recibe la pagina de entrar (o la de crear cuenta) cuando llega con ese ?next=, sin sesion. */
async function tarjeta(next?: string | string[], publicaciones: Fila[] = [SILLA], fallo?: RespuestaFalsa, { tiendas = [BARRO], de = "login" }: { tiendas?: Fila[]; de?: "login" | "register" } = {}) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: null,
    tablas: { products_services: publicaciones, profiles: tiendas },
    ...(fallo ? { errores: { products_services: fallo, profiles: fallo } } : {}),
  });
  const sentry = sentryEspia();
  const pagina = await cargarReal<Pagina>(`app/(auth)/${de}/page.tsx`, {
    stubs: {
      react: { ...React, cache },
      "./login-form": { LoginForm: () => null },
      "./register-form": { RegisterForm: () => null },
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": { createClient: async () => cliente },
      "next/headers": { cookies: async () => ({ get: () => undefined }) },
    },
  });
  const props = { searchParams: Promise.resolve(next === undefined ? {} : { next }) };
  const datos = await pagina.generateMetadata(props);
  const parrafos = buscarElementos(await pagina.default(props), "p").map(textoDe);
  return { datos, tarjeta: datos.openGraph, sentry, peticiones, para: parrafos.find((texto) => texto.includes("para ver")), filtros: peticiones.map(({ url }) => new URL(url).searchParams.get("slug")) };
}

test("el enlace de una publicacion trae su titulo, su foto y una descripcion corta", async () => {
  const { datos, tarjeta: og, filtros } = await tarjeta("/hogar/silla-de-madera");
  assert.deepEqual(filtros, ["eq.silla-de-madera"]);
  assert.equal(og?.title, "Silla de madera");
  assert.equal(og?.description, "Hecha en Cholula, con garantía.");
  assert.deepEqual(og?.images, [FOTO]);
  assert.deepEqual([datos.twitter?.title, datos.twitter?.images], ["Silla de madera", [FOTO]]);
  assert.equal(datos.title, "Iniciar sesión", "la pestaña dice donde esta la persona");
});

test("la direccion de la tarjeta es la de esta pagina, no la de la ficha que manda aqui", async () => {
  const { tarjeta: og } = await tarjeta("/hogar/silla-de-madera");
  assert.equal(og?.url, "https://vicinomarket.com/login?next=%2Fhogar%2Fsilla-de-madera");
});

test("una descripcion larga se corta y una vacia dice que hacer", async () => {
  const larga = await tarjeta("/hogar/silla", [{ ...SILLA, descripcion: "palabra ".repeat(100) }]);
  assert.ok(String(larga.tarjeta?.description).length <= 160);
  for (const descripcion of [null, ""]) {
    const { tarjeta: og } = await tarjeta("/hogar/silla", [{ ...SILLA, descripcion }]);
    assert.equal(og?.description, "Entra a VICINO para verla y escribirle a quien la publicó.");
  }
});

test("sin foto sale la imagen de VICINO", async () => {
  const { tarjeta: og } = await tarjeta("/hogar/silla", [{ ...SILLA, imagen_principal: null, galeria_imagenes: [] }]);
  assert.deepEqual(og?.images, ["/og-image.jpg"]);
});

test("una publicacion que no se puede ver sin cuenta deja la tarjeta general", async () => {
  const { tarjeta: og, sentry } = await tarjeta("/hogar/en-pausa", []);
  assert.equal(og, undefined);
  assert.equal(sentry.captureException.llamadas.length, 0);
});

test("dice para que hace falta la cuenta, con el titulo de la publicacion y una sola lectura", async () => {
  for (const [de, dice] of [
    ["login", "Entra o crea tu cuenta gratis para ver «Silla de madera»."],
    ["register", "Crea tu cuenta gratis para ver «Silla de madera»."],
  ] as const) {
    const { para, filtros } = await tarjeta("/hogar/silla-de-madera", [SILLA], undefined, { de });
    assert.equal(para, dice);
    assert.equal(filtros.length, 1, de);
  }
});

test("un titulo larguisimo se corta, y si no se puede leer no se dice nada", async () => {
  const larga = await tarjeta("/hogar/silla", [{ ...SILLA, titulo: "palabra ".repeat(40) }]);
  assert.ok((larga.para ?? "").length < 140, larga.para);
  for (const titulos of [[], [{ ...SILLA, titulo: " " }]]) assert.equal((await tarjeta("/hogar/silla", titulos)).para, undefined);
});

test("si la base no contesta, la pagina de entrar sale igual, sin esa linea", async () => {
  const { cliente } = crearSupabaseFalso({ usuario: null, alPedir: () => new Promise(() => {}) });
  const { tituloDelDestino } = await cargarReal<typeof import("./tarjeta-del-destino")>("lib/seo/tarjeta-del-destino.ts", {
    stubs: { "@sentry/nextjs": sentryEspia(), "@/lib/supabase/server": { createClient: async () => cliente } },
  });
  assert.equal(await tituloDelDestino("/hogar/silla"), null);
});

test("el enlace de una tienda trae su nombre publico, su foto y su descripcion", async () => {
  const { datos, tarjeta: og, peticiones, para } = await tarjeta(TIENDA);
  assert.deepEqual([og?.title, og?.description, og?.images], ["Barro de Ana", "Loza hecha a mano.", [BARRO.foto]]);
  assert.equal(og?.url, `https://vicinomarket.com/login?next=${encodeURIComponent(TIENDA)}`);
  assert.equal((datos.twitter as { card?: string }).card, "summary");
  assert.equal(para, undefined);
  const { pathname, searchParams } = new URL(peticiones[0]!.url);
  assert.equal(pathname, "/rest/v1/profiles");
  assert.deepEqual(["id", "es_vendedor", "is_hidden"].map((filtro) => searchParams.get(filtro)), [`eq.${TIENDA.split("/")[2]}`, "eq.true", "eq.false"]);
});

test("una tienda sin foto ni descripcion tambien tiene tarjeta; una que no se ve, la general", async () => {
  const { tarjeta: og } = await tarjeta(TIENDA, [], undefined, { tiendas: [{ ...BARRO, seller_type: "personal", foto: null, descripcion_negocio: null }] });
  assert.deepEqual([og?.title, og?.description, og?.images], ["Ana López", "Entra a VICINO para ver lo que vende y escribirle.", ["/og-image.jpg"]]);
  assert.equal((await tarjeta(TIENDA, [], undefined, { tiendas: [] })).tarjeta, undefined);
});

test("lo que no es una publicacion ni una tienda no pregunta nada a la base", async () => {
  for (const next of [
    undefined, "/", "/chat", "/vendedor/x", `${TIENDA}/resenas`, "/comunidades/x", "/hogar", "/hogar/silla/qr",
    "//otro.example/silla", "https://otro.example/hogar/silla", "/login/silla", ["/hogar/silla", "/hogar/mesa"],
  ]) {
    const { tarjeta: og, peticiones, para } = await tarjeta(next);
    assert.deepEqual([og, peticiones, para], [undefined, [], undefined], String(next));
  }
});

test("si la base falla, se entra igual y queda en Sentry", async () => {
  const { datos, tarjeta: og, sentry } = await tarjeta("/hogar/silla", [], { status: 503, body: { code: "PGRST000", message: "sin conexion" } });
  assert.equal(og, undefined);
  assert.equal(datos.title, "Iniciar sesión");
  assert.equal(sentry.captureException.llamadas.length, 1);
  assert.equal((await tarjeta(TIENDA, [], { status: 503, body: { code: "PGRST000", message: "sin conexion" } })).tarjeta, undefined);
});
