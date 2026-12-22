import assert from "node:assert/strict";
import test from "node:test";
import { sanearEventoDeGrabacion } from "./saneo-replay";
import { sanearBreadcrumb, sanearEvento, sanearSpanEnviado } from "./saneo-ubicacion";

// Como nombra Sentry lo que se toca, con una persona sintetica en cada atributo que puede llevarla.
const TOCADO = 'ul.space-y-2[aria-label="Cuentas de Lupe"] > li > button#cuenta-0b1c.flex.min-h-14[aria-label="Continuar como Lupe"][type="button"][title="Lupe"]';
const LIMPIO = 'ul.space-y-2 > li > button.flex.min-h-14[type="button"]';

test("lo que alguien toca o escribe queda en Sentry sin el nombre de nadie", () => {
  for (const category of ["ui.click", "ui.input"]) {
    assert.equal(sanearBreadcrumb({ category, message: TOCADO })?.message, LIMPIO);
    assert.equal(sanearEvento({ breadcrumbs: [{ category, message: TOCADO }] }).breadcrumbs?.[0]?.message, LIMPIO);
  }
});

test("un nombre con comillas, corchetes, flechas o numeral tambien se va", () => {
  for (const nombre of ['La "Güera"', "Ana [ventas]", "Beto > Puebla", 'Caro"] x', "#1 Tacos", "Dani\nMar"]) {
    const miga = sanearBreadcrumb({ category: "ui.click", message: `div.fila > img.size-10[alt="${nombre}"]` });
    assert.equal(miga?.message, "div.fila > img.size-10", nombre);
  }
});

test("tampoco lo llevan las mediciones, que nombran igual el elemento", () => {
  assert.equal(sanearSpanEnviado({ op: "ui.interaction.click", description: TOCADO }).description, LIMPIO);
  const data = { "lcp.element": TOCADO, "cls.source.1": TOCADO, "browser.web_vital.lcp.element": TOCADO, "browser.web_vital.cls.source.2": TOCADO };
  const evento = sanearEvento({ contexts: { trace: { data } } });
  assert.deepEqual(evento.contexts?.trace, { data: Object.fromEntries(Object.keys(data).map((clave) => [clave, LIMPIO])) });
});

test("ni la grabacion de un error, que ademas guarda sus atributos sueltos", () => {
  const evento = sanearEventoDeGrabacion({
    type: 5,
    data: { tag: "breadcrumb", payload: {
      category: "ui.click",
      message: TOCADO,
      data: { node: { id: 4, tagName: "button", attributes: { class: "flex", "aria-label": "Continuar como Lupe", alt: "Lupe", title: "Lupe" } } },
    } },
  });
  assert.equal(evento?.data.payload.message, LIMPIO);
  assert.equal(evento?.data.payload.data.node.attributes.class, "flex");
  assert.doesNotMatch(JSON.stringify(evento), /Lupe/);
});

test("un texto que no nombra un elemento se queda igual", () => {
  const consola = { category: "console", message: 'button#x[aria-label="y"]' };
  assert.equal(sanearBreadcrumb(consola), consola);
  const consulta = { op: "db.query", description: "button#x" };
  assert.equal(sanearSpanEnviado(consulta).description, "button#x");
  const sinNombre = { category: "ui.click", message: 'form.space-y-4 > input.w-full[type="email"]' };
  assert.equal(sanearBreadcrumb(sinNombre), sinNombre);
});
