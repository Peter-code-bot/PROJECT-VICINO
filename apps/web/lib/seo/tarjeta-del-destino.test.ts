/**
 * La tarjeta del enlace de una publicacion. WhatsApp no tiene sesion: la ficha
 * lo manda a /login?next=<ficha> y ahi solo encontraba la tarjeta general de
 * VICINO, sin decir que se le estaba compartiendo.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Metadata } from "next";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../pruebas/supabase-falso";

type Pagina = { generateMetadata: (props: { searchParams?: Promise<{ next?: string | string[] }> }) => Promise<Metadata> };

const FOTO = "https://base.invalid/storage/v1/object/public/product-media/u1/silla.jpg";
const SILLA: Fila = { titulo: "Silla de madera", descripcion: "Hecha en Cholula, con garantía.", imagen_principal: FOTO, galeria_imagenes: [FOTO] };

/** Lo que recibe la pagina de entrar cuando llega con ese ?next=, sin sesion. */
async function tarjeta(next?: string | string[], publicaciones: Fila[] = [SILLA], fallo?: RespuestaFalsa) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: null,
    tablas: { products_services: publicaciones },
    ...(fallo ? { errores: { products_services: fallo } } : {}),
  });
  const sentry = sentryEspia();
  const pagina = await cargarReal<Pagina>("app/(auth)/login/page.tsx", {
    stubs: {
      "./login-form": { LoginForm: () => null },
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": { createClient: async () => cliente },
    },
  });
  const datos = await pagina.generateMetadata({ searchParams: Promise.resolve(next === undefined ? {} : { next }) });
  return { datos, tarjeta: datos.openGraph, sentry, filtros: peticiones.map(({ url }) => new URL(url).searchParams.get("slug")) };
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

test("lo que no es una publicacion no pregunta nada a la base", async () => {
  for (const next of [
    undefined, "/", "/chat", "/vendedor/30000000-0000-4000-8000-000000000001", "/comunidades/x", "/hogar", "/hogar/silla/qr",
    "//otro.example/silla", "https://otro.example/hogar/silla", "/login/silla", ["/hogar/silla", "/hogar/mesa"],
  ]) {
    const { tarjeta: og, filtros } = await tarjeta(next);
    assert.deepEqual([og, filtros], [undefined, []], String(next));
  }
});

test("si la base falla, se entra igual y queda en Sentry", async () => {
  const { datos, tarjeta: og, sentry } = await tarjeta("/hogar/silla", [], { status: 503, body: { code: "PGRST000", message: "sin conexion" } });
  assert.equal(og, undefined);
  assert.equal(datos.title, "Iniciar sesión");
  assert.equal(sentry.captureException.llamadas.length, 1);
});
