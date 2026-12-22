/**
 * El aviso del chat de otra cuenta cuando no se pudo abrir
 * (app/(marketplace)/chat/[id]/chat-de-otra-cuenta.tsx):
 *   - «Volver a Chats» tiene la forma del Button secondary lg, hover incluido,
 *     sacada de clasesDeBoton y no de una copia de sus clases;
 *   - sus dos textos son los de app/error.tsx, de una sola constante.
 *
 * El cascaron no se puede importar en node (ChatWindow carga CSS modules): por
 * eso VolverAChats vive en components/chat/volver-a-chats.tsx.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import ErrorDePagina from "@/app/error";
import { VolverAChats } from "@/components/chat/volver-a-chats";
import { Button, clasesDeBoton } from "@/components/ui/button";
import { PAGINA_NO_CARGO } from "@/lib/textos-de-error";

const ROUTER: AppRouterInstance = {
  back() {},
  forward() {},
  refresh() {},
  push() {},
  replace() {},
  prefetch() {},
  bfcacheId: "prueba",
};

/** El anillo de foco que el enlace ya tenia y que Button no trae. */
const FOCO = ["focus-visible:outline-2", "focus-visible:outline-offset-2", "focus-visible:outline-primary"];

/** Las clases del primer elemento con `class` del html. */
function clasesDe(html: string): string[] {
  const clase = /class="([^"]*)"/.exec(html)?.[1];
  assert.ok(clase !== undefined, `sin atributo class en ${html}`);
  return clase.split(/\s+/).filter(Boolean);
}

test("«Volver a Chats» lleva todas las clases del Button secondary lg, hover incluido, y su anillo de foco", () => {
  const enlace = clasesDe(
    renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: ROUTER }, createElement(VolverAChats))),
  );
  const boton = clasesDe(renderToStaticMarkup(createElement(Button, { variant: "secondary", size: "lg" }, "Volver")));
  assert.deepEqual(
    boton.filter((clase) => !enlace.includes(clase)),
    [],
    "clases del Button secondary lg que le faltan al enlace",
  );
  assert.ok(enlace.includes("hover:shadow-[inset_0_0_0_1px_var(--brand-tint-strong)]"));
  assert.deepEqual(
    FOCO.filter((clase) => !enlace.includes(clase)),
    [],
  );
});

test("el aviso de pagina sin cargar es una constante, con sus textos letra por letra, y app/error.tsx la pinta", () => {
  assert.deepEqual(PAGINA_NO_CARGO, {
    titulo: "No pudimos cargar esta página",
    detalle: "Comprueba tu conexión e intenta de nuevo.",
  });
  const html = renderToStaticMarkup(
    createElement(ErrorDePagina, { error: new Error("prueba"), reset: () => {}, retry: () => {} }),
  );
  assert.match(html, new RegExp(`<h1[^>]*>${PAGINA_NO_CARGO.titulo}</h1>`));
  assert.match(html, new RegExp(`<p[^>]*>${PAGINA_NO_CARGO.detalle}</p>`));
});

test("Button pinta exactamente clasesDeBoton(variant, size)", () => {
  const casos = [
    ["primary", "md"],
    ["secondary", "lg"],
    ["ghost", "sm"],
    ["danger", "icon"],
  ] as const;
  for (const [variant, size] of casos) {
    const html = renderToStaticMarkup(createElement(Button, { variant, size }, "x"));
    assert.equal(clasesDe(html).join(" "), clasesDeBoton(variant, size), `${variant} ${size}`);
  }
});
