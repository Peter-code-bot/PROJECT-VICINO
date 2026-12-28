/** Lo marcado con `inert` no se puede cambiar tampoco en los Safari que no lo conocen, o que no lo cumplen del todo. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal } from "./pruebas/cargar-real";

type Donde = "un campo" | "una lista" | "un botón de fuera" | "nada";

/** Una página de ese navegador. `ocurre` devuelve lo que el respaldo hizo con lo que pasa ahí. */
async function pagina({ conoceInert }: { conoceInert: boolean }) {
  const oyentes = new Map<string, (evento: object) => void>();
  const hecho = new Set<string>();
  const hizo = (que: string) => () => { hecho.add(que); };
  class Element {
    constructor(private readonly donde: Donde) {}
    closest = (selector: string) => {
      assert.equal(selector, "[inert]");
      return this.donde === "un campo" || this.donde === "una lista" ? this : null;
    };
    matches = (selector: string) => {
      assert.equal(selector, "select");
      return this.donde === "una lista";
    };
    blur = hizo("suelta el foco");
  }
  class HTMLElement extends Element {}
  if (conoceInert) Object.assign(HTMLElement.prototype, { inert: false });
  const document = { body: new HTMLElement("nada") };
  let anchorNode: Element | null = null;
  const window = {
    addEventListener: (tipo: string, alOcurrir: (evento: object) => void, captura: unknown) => {
      assert.equal(captura, true, "antes que los de React");
      oyentes.set(tipo, alOcurrir);
    },
    getSelection: () => ({ anchorNode }),
  };
  await cargarReal("lib/respaldo-de-inert.ts", { globales: { window, document, Element, HTMLElement } });
  return {
    escucha: [...oyentes.keys()].sort(),
    ocurre: (tipo: string, { en = "un campo", key = "", cursorDentro = false }: { en?: Donde; key?: string; cursorDentro?: boolean } = {}) => {
      hecho.clear();
      anchorNode = new Element(cursorDentro ? "un campo" : "nada");
      const target = en === "nada" ? document.body : new HTMLElement(en);
      oyentes.get(tipo)?.({ key, target, preventDefault: hizo("sin efecto"), stopImmediatePropagation: hizo("no llega a la pantalla") });
      return [...hecho];
    },
  };
}

const DETENIDO = ["sin efecto", "no llega a la pantalla"];

test("si no lo conoce, lo que se teclea, se dicta o se activa dentro no cambia nada, y el campo conserva el foco", async () => {
  const { ocurre } = await pagina({ conoceInert: false });
  assert.deepEqual(ocurre("beforeinput"), DETENIDO);
  assert.deepEqual(ocurre("click"), DETENIDO, "un lector de pantalla activa sin tocar");
  for (const key of ["a", "Backspace", "Enter", " ", "ArrowDown"]) assert.deepEqual(ocurre("keydown", { key }), DETENIDO, key);
  assert.deepEqual(ocurre("focusin", { en: "una lista" }), ["suelta el foco"], "en el iPhone, entrar en una es abrirla");
  assert.deepEqual(ocurre("focusin"), [], "en los demás no: Tab volvía a empezar desde arriba y no se llegaba a lo que sigue");
});

test("si lo conoce, detiene lo que Safari haría donde quedó el cursor, aunque el campo ya no tenga el foco", async () => {
  const { escucha, ocurre } = await pagina({ conoceInert: true });
  assert.deepEqual(escucha, ["beforeinput", "keydown"], "de lo demás se encarga el navegador");
  for (const key of ["Backspace", "Delete"]) assert.deepEqual(ocurre("keydown", { en: "nada", key, cursorDentro: true }), DETENIDO, key);
  assert.deepEqual(ocurre("beforeinput"), DETENIDO, "lo que se escribe");
});

test("con Tab y Escape se sale, y fuera de lo marcado no se mete, tampoco con el cursor todavía dentro", async () => {
  for (const conoceInert of [false, true]) {
    const { escucha, ocurre } = await pagina({ conoceInert });
    for (const key of ["Tab", "Escape"]) assert.deepEqual(ocurre("keydown", { key, cursorDentro: true }), [], key);
    for (const cursorDentro of [false, true]) {
      for (const tipo of escucha) assert.deepEqual(ocurre(tipo, { en: "un botón de fuera", key: "a", cursorDentro }), [], tipo);
      for (const key of ["Enter", " ", "Backspace"]) assert.deepEqual(ocurre("keydown", { en: "un botón de fuera", key, cursorDentro }), [], `«${key}» en un botón de fuera`);
      for (const key of ["F5", "PageDown", "ArrowDown", " "]) assert.deepEqual(ocurre("keydown", { en: "nada", key, cursorDentro }), [], `«${key}» sin el foco en nada`);
    }
  }
});
