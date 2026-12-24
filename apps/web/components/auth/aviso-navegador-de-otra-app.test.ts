/**
 * Quien abre VICINO dentro de Instagram o Facebook no puede entrar con Google. El aviso se lo dice y le
 * da cómo salir a su navegador; a los demás no se les pinta nada.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, buscarPorProp, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

type Modulo = typeof import("./aviso-navegador-de-otra-app");

const ARCHIVO = "components/auth/aviso-navegador-de-otra-app.tsx";
const SITIO = new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "https://vicinomarket.com");
const REGISTRO = "/register?next=%2Fempezar-a-vender";

const SIN_NOMBRE = "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240905.003; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.6723.58 Mobile Safari/537.36";
const INSTAGRAM_ANDROID = `${SIN_NOMBRE} Instagram 355.1.0.44.103 Android (34/14; 420dpi; 1080x2205; Google/google; Pixel 8; shiba; shiba; en_US; 658190016)`;
const INSTAGRAM_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_5_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/23F84 Instagram 444.0.0.31.65 (iPhone18,3; iOS 26_5_2; en_US; en; scale=3.00; 1206x2622; IABMV/1; 1047335181) NW/7 Safari/604.1";
const CHROME = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Mobile Safari/537.36";

interface Opciones {
  /** Dentro de la app de VICINO. */
  nativa?: boolean;
  /** La página que se está viendo. */
  direccion?: string;
  /** Lo que todavía dice la barra del navegador, si es otra cosa. */
  barra?: string;
  portapapeles?: boolean;
}

/** Como queda en ese teléfono, después de cargar. */
async function abrir(userAgent: string, { nativa = false, direccion = `${SITIO.origin}${REGISTRO}`, barra = direccion, portapapeles = true }: Opciones = {}) {
  const pintor = pintorDeCliente();
  const pagina = new URL(direccion);
  const copiado: string[] = [];
  const compartido: unknown[] = [];
  const { AvisoNavegadorDeOtraApp } = await cargarReal<Modulo>(ARCHIVO, {
    stubs: {
      react: { ...pintor.react, useSyncExternalStore: (_oir: unknown, leer: () => unknown) => leer() },
      "@capacitor/core": { Capacitor: { isNativePlatform: () => nativa } },
      "next/navigation": { usePathname: () => pagina.pathname, useSearchParams: () => pagina.searchParams },
    },
    globales: {
      window: { location: new URL(barra) },
      navigator: {
        userAgent,
        share: async (datos: unknown) => { compartido.push(datos); },
        clipboard: { writeText: async (texto: string) => { if (!portapapeles) throw new Error("no"); copiado.push(texto); } },
      },
    },
  });
  const aviso = pintor.montar(AvisoNavegadorDeOtraApp, undefined);
  return {
    copiado, compartido,
    arbol: aviso.arbol,
    tocar: aviso.tocar,
    texto: () => textoDe(aviso.arbol()),
    enlaces: () => buscarElementos(aviso.arbol(), "a").map((enlace) => [textoDe(enlace), enlace.props?.href]),
    /** Lo que un lector de pantalla dice solo, cuando le toca. */
    anuncios: () => buscarPorProp(aviso.arbol(), "role", "status").map((props) => textoDe(props.children)),
  };
}

test("en Android, el botón abre esta misma página fuera de la app, sin escoger el navegador", async () => {
  const aviso = await abrir(INSTAGRAM_ANDROID);
  assert.deepEqual(aviso.enlaces(), [["Abrir en mi navegador", `intent://${SITIO.host}${REGISTRO}#Intent;scheme=https;end`]]);
  assert.match(aviso.texto(), /Abre VICINO en tu navegador/);
  assert.match(aviso.texto(), /Estás dentro de Instagram y desde aquí Google no deja entrar\./);
  assert.match(aviso.texto(), /¿No se abre\?.*tres puntos.*«Abrir en el navegador»/);
});

test("si no se sabe qué app es, lo dice sin nombrarla", async () => {
  assert.match((await abrir(SIN_NOMBRE)).texto(), /Estás en el navegador de otra app y desde aquí Google no deja entrar\./);
});

test("en iPhone dice cómo salir y copia el enlace, sin abrir la hoja de compartir", async () => {
  const aviso = await abrir(INSTAGRAM_IPHONE);
  assert.match(aviso.texto(), /Estás dentro de Instagram y desde aquí Google no deja entrar\..*tres puntos.*«Abrir en el navegador»/);
  assert.deepEqual(aviso.enlaces(), [], "un intent:// solo sirve en Android");
  assert.doesNotMatch(aviso.texto(), /Enlace copiado/);
  await aviso.tocar("Copiar enlace");
  assert.deepEqual([aviso.copiado, aviso.compartido], [[`${SITIO.origin}${REGISTRO}`], []]);
  assert.match(aviso.anuncios().at(-1) ?? "", /Enlace copiado/);
});

test("en iPhone, si no se pudo copiar lo dice y enseña la dirección", async () => {
  const aviso = await abrir(INSTAGRAM_IPHONE, { portapapeles: false });
  assert.ok(!aviso.texto().includes(REGISTRO));
  await aviso.tocar("Copiar enlace");
  assert.match(aviso.anuncios().at(-1) ?? "", /No se pudo copiar/);
  assert.ok(aviso.texto().includes(`${SITIO.origin}${REGISTRO}`));
  assert.doesNotMatch(aviso.texto(), /Enlace copiado/);
});

test("siempre lleva al dominio propio, y lo que traiga la dirección no lo cambia", async () => {
  const trampa = "/login?next=%2Fx%23Intent%3Bpackage%3Dotra.app%3Bend&fbclid=abc";
  const direccion = `https://ajeno.invalid${trampa}#abajo`;
  const enAndroid = await abrir(INSTAGRAM_ANDROID, { direccion });
  assert.equal(enAndroid.enlaces()[0]?.[1], `intent://${SITIO.host}${trampa}#Intent;scheme=https;end`);
  const enIphone = await abrir(INSTAGRAM_IPHONE, { direccion });
  await enIphone.tocar("Copiar enlace");
  assert.deepEqual(enIphone.copiado, [`${SITIO.origin}${trampa}`]);
});

test("al pasar de «Iniciar sesión» a «Crear cuenta» lleva a la nueva, aunque la barra aún diga la anterior", async () => {
  // Next cambia la barra después de pintar, y no vuelve a pintar por eso.
  const barra = `${SITIO.origin}/login?next=%2Fguardados`;
  const enAndroid = await abrir(INSTAGRAM_ANDROID, { barra });
  assert.equal(enAndroid.enlaces()[0]?.[1], `intent://${SITIO.host}${REGISTRO}#Intent;scheme=https;end`);
  const enIphone = await abrir(INSTAGRAM_IPHONE, { barra });
  await enIphone.tocar("Copiar enlace");
  assert.deepEqual(enIphone.copiado, [`${SITIO.origin}${REGISTRO}`]);
});

test("se anuncia sin interrumpir, y al copiar no se vuelve a leer todo", async () => {
  const aviso = await abrir(INSTAGRAM_IPHONE);
  const [alCargar] = aviso.anuncios();
  assert.match(alCargar ?? "", /Abre VICINO en tu navegador.*Estás dentro de Instagram/);
  await aviso.tocar("Copiar enlace");
  assert.equal(aviso.anuncios()[0], alCargar);
  assert.doesNotMatch(renderToStaticMarkup(aviso.arbol() as ReactElement), /role="alert"|assertive/);
});

test("se toca en 44 px o más", async () => {
  assert.match(renderToStaticMarkup((await abrir(INSTAGRAM_ANDROID)).arbol() as ReactElement), /<a [^>]*min-h-1[12]\b/);
  assert.match(renderToStaticMarkup((await abrir(INSTAGRAM_IPHONE)).arbol() as ReactElement), /<button [^>]*min-h-1[12]\b/);
});

test("en un navegador normal y en la app de VICINO no sale nada", async () => {
  assert.equal((await abrir(CHROME)).arbol(), null);
  // El navegador de nuestra app también es interno: su user agent trae «; wv)».
  assert.equal((await abrir(`${SIN_NOMBRE} VICINO-Android`, { nativa: true })).arbol(), null);
});

test("el HTML del servidor no lo trae", async () => {
  const { AvisoNavegadorDeOtraApp } = await cargarReal<Modulo>(ARCHIVO, {
    globales: { navigator: { userAgent: INSTAGRAM_ANDROID }, window: { location: new URL(REGISTRO, SITIO) } },
  });
  assert.equal(renderToStaticMarkup(createElement(AvisoNavegadorDeOtraApp)), "");
});

/** El HTML de la pantalla, con «AVISO» donde va el aviso y sin lo demás que trae de fuera. */
async function pantalla(archivo: string, exporta: string, props: object = {}, stubs: Record<string, object> = {}) {
  const modulo = await cargarReal<Record<string, (props: object) => ReactElement>>(archivo, {
    stubs: {
      "next/navigation": { useRouter: () => ({}), useSearchParams: () => new URL(REGISTRO, SITIO).searchParams },
      "@/components/auth/aviso-navegador-de-otra-app": { AvisoNavegadorDeOtraApp: () => "AVISO" },
      ...stubs,
    },
    aislarEntrada: { reales: ["react", "@/hooks/use-entrar-con-proveedor", "@/lib/auth/contexto-temporal", "@/lib/auth/otp-formato", "@/lib/auth/viene-a-vender"] },
  });
  return renderToStaticMarkup(createElement(modulo[exporta]!, props));
}

test("en «Crear cuenta» va debajo del encabezado y arriba de lo demás", async () => {
  assert.match(await pantalla("app/(auth)/register/register-form.tsx", "RegisterForm"), /^<form[^>]*><div[^>]*><h1[^>]*>[^<]*<\/h1><p[^>]*>[^<]*<\/p><\/div>AVISO<div/);
});

test("en «Iniciar sesión» va arriba del formulario: el encabezado lo pone la página", async () => {
  assert.match(await pantalla("app/(auth)/login/login-form.tsx", "LoginForm"), /^<form[^>]*>AVISO<div/);
});

test("en la pantalla del código sale con los botones de Google y Apple, no antes", async () => {
  const delCodigo = (desde: number) => pantalla("app/(auth)/register/verificar-codigo.tsx", "VerificarCodigo", { email: "ana@ejemplo.com", destino: null }, {
    "@/lib/auth/verificacion-pendiente": { leerPendienteDesde: () => desde, guardarPendiente: () => undefined },
    "@/components/auth/botones-de-proveedor": { BotonesDeProveedor: () => "BOTONES" },
  });
  assert.match(await delCodigo(0), /También puedes entrar con Google o con Apple\.<\/p>AVISOBOTONES/);
  assert.doesNotMatch(await delCodigo(Date.now()), /AVISO|BOTONES/, "todavía no se ofrecen");
});
