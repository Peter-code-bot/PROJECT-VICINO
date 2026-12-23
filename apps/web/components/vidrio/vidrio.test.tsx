/**
 * Vidrio de glisse (spec Liquid Glass de Javier, 22-nov-2026).
 *
 * Desde apps/web:
 *   node --import tsx --import ./lib/vidrio/pruebas/sin-server-only.mjs --test components/vidrio/vidrio.test.tsx
 *
 * (sin-server-only: la barra y el header importan, de lejos, acciones de
 * servidor que cargan "server-only", que fuera de Next no existe.)
 *
 * Cubre lo que se rompe sin hacer ruido:
 *   - El contrato con la app iOS (ios/App/App/CromoNativo.swift), que oculta
 *     la barra y el header web y dibuja los suyos leyendo este marcado. Si se
 *     pierde, en iOS no falla nada: simplemente desaparece lo nativo.
 *   - Que el Switch y el SegmentedControl de glisse se anuncien bien.
 *   - La cuenta del tope de 3 capas de vidrio por pantalla.
 *   - Que las tarjetas de producto no gasten capas de vidrio: la spec prohibe
 *     el vidrio en ProductCard y cada corazon desenfocado era una capa mas.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Switch } from "glisse";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { FavoritoInactivoCard } from "@/app/(marketplace)/favoritos/favorito-inactivo-card";
import { SubTabs } from "@/components/comunidades/sub-tabs";
import { BottomNav } from "@/components/layout/bottom-nav";
import { Header, esConversacion, esHiloDeComunidad } from "@/components/layout/header";
import { ProductCard } from "@/components/product/product-card";
import {
  TOPE_CAPAS_VIDRIO,
  capasDeVidrioVisibles,
  esCapaDeVidrio,
  type CajaDeVidrio,
} from "@/lib/vidrio/capas";

const enRuta = (ruta: string, nodo: ReactNode) =>
  renderToStaticMarkup(<PathnameContext.Provider value={ruta}>{nodo}</PathnameContext.Provider>);

/** Las etiquetas de apertura de los <a> y <button>, en orden. */
const controles = (html: string) => html.match(/<(a|button)\b[^>]*>/g) ?? [];
const atributo = (etiqueta: string, nombre: string) =>
  etiqueta.match(new RegExp(`\\s${nombre}="([^"]*)"`))?.[1];

/**
 * Las clases del marcado que le ponen backdrop-filter a un elemento: las
 * utilidades backdrop-* de Tailwind y el vidrio de globals.css y de glisse.
 */
const VIDRIO_CON_NOMBRE = new Set(["glass", "glass-dark", "vidrio", "regresar-flotante", "lg-glass"]);
const clasesDeVidrio = (html: string) =>
  (html.match(/\sclass="[^"]*"/g) ?? [])
    .flatMap((clase) => clase.slice(clase.indexOf('"') + 1, -1).split(/\s+/))
    .filter((clase) => clase.includes("backdrop-") || VIDRIO_CON_NOMBRE.has(clase));

test("barra inferior: el marcado que lee la app iOS sigue igual", () => {
  const html = enRuta("/chat", <BottomNav isVendedor />);
  assert.match(html, /^<nav\b[^>]*aria-label="Navegación principal"/);
  const pestanas = controles(html).filter((c) => atributo(c, "id")?.startsWith("nav-"));
  assert.deepEqual(
    pestanas.map((c) => [atributo(c, "id"), atributo(c, "aria-label"), atributo(c, "href")]),
    [
      ["nav-inicio", "Inicio", "/"],
      ["nav-buscar", "Buscar", "/buscar"],
      ["nav-vender", "Vender", "/vender"],
      ["nav-chat", "Chat", "/chat"],
      ["nav-perfil", "Perfil", "/perfil"],
    ],
  );
  // Solo la pestaña de la ruta lleva aria-current (CromoNativo lo lee para
  // saber cual pintar activa).
  assert.deepEqual(
    pestanas.filter((c) => atributo(c, "aria-current") === "page").map((c) => atributo(c, "id")),
    ["nav-chat"],
  );
  // Vender ya no es el boton verde elevado: es una pestaña en medio, y para
  // CromoNativo «central» es la clase liquid-nav-fab, que ya no existe.
  assert.ok(!html.includes("liquid-nav-fab"));
  // Un solo landmark: glisse no añade otro role="navigation" dentro del <nav>.
  assert.ok(!html.includes('role="navigation"'));
  // Restauracion de scroll de las pestañas (lib/navigation/restauracion-ui.ts).
  for (const c of pestanas.filter((c) => atributo(c, "id") !== "nav-vender")) {
    assert.equal(atributo(c, "data-tab-prefetch"), "true", atributo(c, "id"));
  }
});

test("barra inferior: cuatro pestañas sin modo vendedor y oculta en el detalle de un chat", () => {
  const html = enRuta("/", <BottomNav isVendedor={false} />);
  const ids = controles(html).map((c) => atributo(c, "id")).filter(Boolean);
  assert.deepEqual(ids, ["nav-inicio", "nav-buscar", "nav-chat", "nav-perfil"]);
  assert.equal(enRuta("/chat/abc", <BottomNav isVendedor />), "");
  assert.equal(enRuta("/vender", <BottomNav isVendedor />), "");
});

test("header: las cuatro acciones con el mismo padre, como las busca la app iOS", () => {
  const html = enRuta(
    "/",
    <Header isAdmin user={{ id: "11111111-1111-4111-8111-111111111111" }} profile={{ nombre: "Ana" }} />,
  );
  // La capsula se marca entera: en iOS no debe quedar su vidrio vacio debajo
  // de la capsula nativa.
  assert.match(html, /data-cromo-cabecera=""/);
  // CromoNativo: header a[aria-label=...] x3 y header button[aria-label="Menú de cuenta"],
  // los cuatro hijos del mismo elemento (el primero se oculta por su padre).
  const inicio = html.indexOf('<span class="lg-tab-labels"');
  const fin = html.indexOf('<span class="lg-tab-labels lg-tab-lensed"');
  assert.ok(inicio >= 0 && fin > inicio, "la fila de acciones de glisse");
  const fila = html.slice(inicio, fin);
  assert.deepEqual(
    controles(fila).map((c) => [c.startsWith("<a") ? "a" : "button", atributo(c, "aria-label")]),
    [
      ["a", "Panel de admin"],
      ["a", "Rankings"],
      ["a", "Notificaciones"],
      ["button", "Menú de cuenta"],
    ],
  );
  // Limpia en reposo: ninguna accion marcada.
  assert.ok(!fila.includes("data-selected"));
  // Vidrio de verdad (Pedro, 22-nov: «se ve muy blanca»): el contenido pasa
  // por detras de la capsula, asi que el header ya no lleva fondo opaco
  // entero (globals.css, .cabecera-fondo) y la capsula no va plana.
  const cabecera = html.match(/<header\b[^>]*>/)?.[0] ?? "";
  assert.match(cabecera, /\bcabecera-fondo\b/);
  assert.ok(!/\bbg-bg\b/.test(cabecera), cabecera);
  assert.match(html, /class="[^"]*\bcabecera-vidrio"/);
  assert.ok(!html.includes("vidrio-plano"));
});

test("header: dentro de una conversacion no hay cabecera; en la lista de chats si", () => {
  const usuario = { id: "11111111-1111-4111-8111-111111111111" };
  // La app iOS esconde tambien su capsula nativa: el puente no encuentra
  // acciones en el header.
  assert.equal(enRuta("/chat/abc", <Header user={usuario} />), "");
  assert.equal(enRuta("/chat/abc/archivos", <Header user={usuario} />), "");
  for (const ruta of ["/chat", "/chat/", "/", "/comunidades"]) {
    assert.match(enRuta(ruta, <Header user={usuario} />), /data-cromo-cabecera=""/, ruta);
  }
  // Misma regla que la barra inferior: los dos se van juntos.
  assert.equal(enRuta("/chat/abc", <BottomNav isVendedor />), "");
});

test("header: en el hilo de una publicacion la capsula va plana (tope de 3 capas)", () => {
  const hilo = enRuta("/comunidades/c1/publicacion/p1", <Header user={null} />);
  assert.match(hilo, /class="[^"]*\bcabecera-vidrio vidrio-plano"/);
  // La comunidad y su muro no son hilo: ahi si desenfoca.
  for (const ruta of ["/comunidades/c1", "/comunidades/c1/publicacion"]) {
    assert.ok(!enRuta(ruta, <Header user={null} />).includes("vidrio-plano"), ruta);
  }
});

test("globals.css: el fondo de la cabecera y el campo del chat sin anillo verde", () => {
  // Desde apps/web, como corre el paso de CI.
  const leer = (ruta: string) => readFileSync(join(process.cwd(), ruta), "utf8");
  const css = leer("app/globals.css");
  // Sin esta regla el header queda transparente de lado a lado y el
  // contenido pasaria por detras del logo.
  assert.match(css, /:root \.cabecera-fondo \{\s*background:\s*linear-gradient/);
  // La linea verde del :focus-visible global, fuera del campo del chat
  // (Pedro, 22-nov), y solo de el.
  assert.match(css, /:root \.campo-sin-anillo:focus,\s*:root \.campo-sin-anillo:focus-visible \{\s*outline: none;/);
  const chat = leer("app/(marketplace)/chat/[id]/chat-window.tsx");
  // El campo se reconoce por su placeholder. Con el chat abierto como otra
  // cuenta del telefono dice "Escribe como <cuenta>..." (chat multicuentas),
  // asi que el de siempre puede venir dentro de una expresion.
  assert.match(chat, /placeholder=(?:"Escribe un mensaje\.\.\."|\{[^}]*"Escribe un mensaje\.\.\."\})[\s\S]{0,300}className="campo-sin-anillo /);
  // Navegacion responsiva IPAD-NAV-01: portrait usa barra inferior/header; landscape o puntero fino usa Sidebar.
  assert.match(css, /\.shell-barra-lateral\s*\{\s*display:\s*none;\s*\}/);
  assert.match(css, /\.shell-barra-inferior\s*\{\s*display:\s*flex;\s*\}/);
  assert.match(css, /@media \(min-width: 768px\) and \(orientation: landscape\) and \(min-height: 500px\),\s*\(min-width: 768px\) and \(hover: hover\) and \(pointer: fine\)/);
  assert.match(enRuta("/", <BottomNav isVendedor />), /\bshell-barra-inferior\b/);
});

test("rutas de la cabecera: conversacion e hilo", () => {
  assert.equal(esConversacion(null), false);
  assert.equal(esConversacion("/chat"), false);
  assert.equal(esConversacion("/chat/"), false);
  assert.equal(esConversacion("/chats/abc"), false);
  assert.equal(esConversacion("/chat/abc"), true);
  assert.equal(esHiloDeComunidad(null), false);
  assert.equal(esHiloDeComunidad("/comunidades/c1/publicacion/"), false);
  assert.equal(esHiloDeComunidad("/comunidades/c1/publicacion/p1"), true);
});

test("header de invitado: sin Admin ni menu de cuenta", () => {
  const html = enRuta("/", <Header user={null} />);
  const etiquetas = controles(html).map((c) => atributo(c, "aria-label")).filter(Boolean);
  assert.ok(etiquetas.includes("Rankings") && etiquetas.includes("Notificaciones"));
  assert.ok(!etiquetas.includes("Panel de admin") && !etiquetas.includes("Menú de cuenta"));
});

test("sub-tabs: control segmentado accesible, con el pendiente nombrado", () => {
  const html = renderToStaticMarkup(<SubTabs active="mias" onChange={() => {}} pendientes={3} />);
  assert.match(html, /role="radiogroup"/);
  assert.match(html, /aria-label="Secciones de comunidades"/);
  const radios = html.match(/<button\b[^>]*role="radio"[^>]*>/g) ?? [];
  assert.equal(radios.length, 3);
  assert.deepEqual(
    radios.map((r) => atributo(r, "aria-checked")),
    ["false", "true", "false"],
  );
  assert.match(html, /aria-label="3 solicitudes pendientes"/);
  // Va sobre el fondo de la pagina: no gasta una capa de vidrio.
  assert.match(html, /class="lg-segmented segmentos-vidrio vidrio-plano"/);
  const grandes = renderToStaticMarkup(<SubTabs active="muro" onChange={() => {}} largeTargets />);
  assert.match(grandes, /segmentos-grandes/);
  assert.ok(!grandes.includes("solicitudes pendientes"));
});

test("switch de glisse: role switch, estado y nombre; y la marca que lee la app iOS", () => {
  const encendido = renderToStaticMarkup(
    <Switch checked aria-label="Modo oscuro" className="cromo-bg-primary" onCheckedChange={() => {}} />,
  );
  const boton = encendido.match(/<button\b[^>]*>/)?.[0] ?? "";
  assert.equal(atributo(boton, "role"), "switch");
  assert.equal(atributo(boton, "aria-checked"), "true");
  assert.equal(atributo(boton, "aria-label"), "Modo oscuro");
  // CromoNativo.swift: activo: /\bbg-primary\b/.test(b.className)
  const claseEncendido = atributo(boton, "class") ?? "";
  assert.ok(/\bbg-primary\b/.test(claseEncendido), claseEncendido);

  const apagado = renderToStaticMarkup(
    <Switch checked={false} aria-label="Modo oscuro" onCheckedChange={() => {}} />,
  );
  const botonApagado = apagado.match(/<button\b[^>]*>/)?.[0] ?? "";
  assert.equal(atributo(botonApagado, "aria-checked"), "false");
  assert.ok(!/\bbg-primary\b/.test(atributo(botonApagado, "class") ?? ""));
});

test("tope de capas: cuenta solo lo que desenfoca, se ve y cae en la pantalla", () => {
  const ventana = { ancho: 375, alto: 812 };
  const capa = (cambios: Partial<CajaDeVidrio> = {}): CajaDeVidrio => ({
    filtro: "blur(3px) saturate(1.5)",
    visibilidad: "visible",
    display: "block",
    opacidad: 1,
    caja: { top: 700, left: 16, width: 343, height: 62 },
    ...cambios,
  });
  assert.equal(TOPE_CAPAS_VIDRIO, 3);
  assert.ok(esCapaDeVidrio(capa(), ventana));
  assert.ok(!esCapaDeVidrio(capa({ filtro: "none" }), ventana), "sin filtro");
  assert.ok(!esCapaDeVidrio(capa({ filtro: "" }), ventana), "sin valor");
  assert.ok(!esCapaDeVidrio(capa({ visibilidad: "hidden" }), ventana), "oculta (la app iOS oculta asi la barra web)");
  assert.ok(!esCapaDeVidrio(capa({ display: "none" }), ventana), "display none");
  assert.ok(!esCapaDeVidrio(capa({ opacidad: 0 }), ventana), "transparente");
  assert.ok(!esCapaDeVidrio(capa({ caja: { top: 900, left: 0, width: 50, height: 50 } }), ventana), "debajo de la pantalla");
  assert.ok(!esCapaDeVidrio(capa({ caja: { top: -80, left: 0, width: 50, height: 50 } }), ventana), "arriba de la pantalla");
  assert.ok(!esCapaDeVidrio(capa({ caja: { top: 10, left: 0, width: 0, height: 50 } }), ventana), "sin ancho");
  assert.ok(esCapaDeVidrio(capa({ caja: { top: -20, left: 0, width: 50, height: 50 } }), ventana), "asomando por arriba");

  // Home: barra inferior + chip de zona sobre el mapa + capsula del header
  // (desde el 22-nov desenfoca); las sub-tabs son vidrio plano y no cuentan.
  const home = [
    capa(),
    capa({ caja: { top: 300, left: 28, width: 150, height: 44 } }),
    capa({ caja: { top: 6, left: 183, width: 192, height: 44 } }),
    capa({ filtro: "none" }),
  ];
  assert.equal(capasDeVidrioVisibles(home, ventana), TOPE_CAPAS_VIDRIO);
  const sobrada = [capa(), capa(), capa(), capa()];
  assert.ok(capasDeVidrioVisibles(sobrada, ventana) > TOPE_CAPAS_VIDRIO);
});

test("tarjeta de producto: el corazon de favoritos no desenfoca y se lee sobre cualquier foto", () => {
  // Medido en produccion a 375 px el 22-nov: cada corazon con backdrop-blur-md
  // era una capa; con dos tarjetas por fila el Home llegaba a 8 al bajar.
  const tarjeta = (isFavorite: boolean) =>
    renderToStaticMarkup(
      <ProductCard
        id="11111111-1111-4111-8111-111111111111"
        titulo="Bicicleta de montaña"
        precio={1500}
        imagen={null}
        categoria="deportes"
        slug="bicicleta-de-montana"
        vendedor={{ nombre: "Ana", trust_level: "nuevo", is_verified: false }}
        rating={0}
        reviewsCount={0}
        isFavorite={isFavorite}
      />,
    );
  const corazon = (html: string, etiqueta: string) =>
    controles(html).find((c) => c.startsWith("<button") && atributo(c, "aria-label") === etiqueta);

  for (const [isFavorite, etiqueta] of [
    [false, "Agregar a favoritos"],
    [true, "Quitar de favoritos"],
  ] as const) {
    const html = tarjeta(isFavorite);
    const boton = corazon(html, etiqueta);
    assert.ok(boton, etiqueta);
    assert.equal(atributo(boton, "aria-pressed"), String(isFavorite), etiqueta);
    assert.deepEqual(clasesDeVidrio(html), [], etiqueta);
  }

  // Sin desenfoque, entre la foto y el corazon blanco solo queda el negro
  // translucido. Peor caso, una foto blanca: el circulo queda en gris
  // (1 - alfa) y el corazon necesita 3:1 contra el (WCAG 1.4.11). El 40 % de
  // antes daba 2.85:1 ahi, con desenfoque o sin el.
  const reposo = atributo(corazon(tarjeta(false), "Agregar a favoritos") ?? "", "class") ?? "";
  const alfa = Number(reposo.match(/(?:^|\s)bg-black\/(\d+)(?=\s|$)/)?.[1]) / 100;
  const gris = 1 - alfa;
  const luminancia = ((gris + 0.055) / 1.055) ** 2.4;
  const contraste = 1.05 / (luminancia + 0.05);
  assert.ok(contraste >= 3, `corazon blanco sobre foto blanca: ${contraste.toFixed(2)}:1 (${reposo})`);
});

test("favorito que ya no esta disponible: el corazon para retirarlo tampoco desenfoca", () => {
  const html = renderToStaticMarkup(
    <FavoritoInactivoCard
      productoId="11111111-1111-4111-8111-111111111111"
      titulo="Bicicleta de montaña"
      imagen={null}
      motivo="pausado"
    />,
  );
  const boton = controles(html).find((c) => c.startsWith("<button") && atributo(c, "aria-label") === "Quitar de favoritos");
  assert.ok(boton);
  assert.deepEqual(clasesDeVidrio(html), []);
});
