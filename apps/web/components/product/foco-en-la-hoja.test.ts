/**
 * Con teclado, Tab da la vuelta dentro de la hoja en vez de salirse al fondo. Con otra capa encima, el Tab es de esa
 * capa. Al cerrar, el foco vuelve a donde estaba.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarPorProp, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

const CONTENIDO = "contenido";

/** Lo justo de un elemento: quién lo contiene, si se ve y si tiene el foco. */
class HTMLElement {
  isConnected = true;
  visible = true;
  clientHeight = 100;
  scrollHeight = 100;
  hijos: HTMLElement[] = [];
  constructor(readonly nombre: string, readonly pagina: { activo: HTMLElement }) {}
  con(...hijos: HTMLElement[]) { this.hijos = hijos; return this; }
  contains(otro: HTMLElement): boolean { return otro === this || this.hijos.some((hijo) => hijo.contains(otro)); }
  focus() { this.pagina.activo = this; }
  getClientRects() { return this.visible ? [{}] : []; }
  querySelectorAll() { return this.hijos; }
}

async function hoja({ soloLista = false } = {}) {
  const pagina = {} as { activo: HTMLElement };
  const nodo = (nombre: string) => new HTMLElement(nombre, pagina);
  const [abre, cerrar, nota, guardar, oculto] = ["abre", "cerrar", "nota", "guardar", "oculto"].map(nodo) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement];
  oculto.visible = false;
  const cuerpo = nodo("cuerpo");
  if (soloLista) cuerpo.scrollHeight = 900;
  const panel = nodo("panel").con(cerrar, ...(soloLista ? [] : [nota, guardar, oculto]));
  const raiz = nodo("raíz").con(panel);
  // El menú del que sale la hoja sigue abierto debajo.
  let capas = [nodo("menú"), raiz, panel];
  pagina.activo = abre;
  const oyentes: Array<(evento: object) => void> = [];
  const efectos: Array<() => (() => void) | void> = [];
  const pintor = pintorDeCliente();
  const { BottomSheet } = await cargarReal<{ BottomSheet: (props: object) => unknown }>("components/product/bottom-sheet.tsx", {
    stubs: {
      react: { ...pintor.react, useEffect: (efecto: () => void) => { efectos.push(efecto); } },
      "@/hooks/use-body-scroll-lock": { useBodyScrollLock: () => {} },
    },
    aislarEntrada: { reales: ["@/lib/utils"] },
    globales: {
      HTMLElement,
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
      document: {
        get activeElement() { return pagina.activo; },
        querySelectorAll: () => capas,
        addEventListener: (_: string, oyente: (evento: object) => void) => oyentes.push(oyente),
        removeEventListener: () => {},
      },
    },
  });
  const arbol = pintor.montar(BottomSheet, { open: true, onClose: () => {}, children: CONTENIDO }).arbol();
  const prender = (props: Record<string, unknown> | undefined, elemento: HTMLElement) => {
    const ref = props?.ref as { current: HTMLElement } | undefined;
    if (ref) ref.current = elemento;
  };
  prender(buscarPorProp(arbol, "role", "dialog")[0], panel);
  prender(buscarPorProp(arbol, "aria-label", "Cerrar").find((boton) => boton.ref), cerrar);
  prender(buscarPorProp(arbol, "children", CONTENIDO)[0], cuerpo);
  const limpiezas = efectos.map((efecto) => efecto());
  return {
    abre, cerrar, nota, guardar, cuerpo, nodo,
    enfocado: () => pagina.activo.nombre,
    encima: (capa: HTMLElement) => { capas = [...capas, capa]; },
    quitaDeEncima: () => { capas = capas.slice(0, -1); },
    /** Lo que hace Tab: true si la hoja decide a dónde va el foco. */
    tab: (desde: HTMLElement, shiftKey = false) => {
      desde.focus();
      let decide = false;
      const evento = { key: "Tab", shiftKey, defaultPrevented: false, preventDefault: () => { decide = true; } };
      for (const oyente of oyentes) oyente(evento);
      return decide;
    },
    seDesmonta: () => { for (const limpiar of limpiezas) limpiar?.(); },
  };
}

test("Tab da la vuelta dentro de la hoja, en los dos sentidos", async () => {
  const abierta = await hoja();
  assert.equal(abierta.enfocado(), "cerrar");
  assert.ok(abierta.tab(abierta.guardar), "tras el último visible");
  assert.equal(abierta.enfocado(), "cerrar");
  assert.ok(abierta.tab(abierta.cerrar, true));
  assert.equal(abierta.enfocado(), "guardar");
  assert.equal(abierta.tab(abierta.nota), false, "en medio, el navegador sigue su orden");
});

test("si el foco quedó en el fondo, Tab lo regresa a la hoja", async () => {
  const abierta = await hoja();
  assert.ok(abierta.tab(abierta.abre));
  assert.equal(abierta.enfocado(), "cerrar");
  assert.ok(abierta.tab(abierta.abre, true));
  assert.equal(abierta.enfocado(), "guardar");
});

test("con un diálogo encima el Tab es del diálogo; al quitarlo vuelve a ser de la hoja", async () => {
  const abierta = await hoja();
  const aceptar = abierta.nodo("aceptar");
  abierta.encima(abierta.nodo("diálogo").con(aceptar));
  assert.equal(abierta.tab(aceptar), false);
  assert.equal(abierta.tab(abierta.guardar), false, "aunque el diálogo aún no tome el foco");
  abierta.quitaDeEncima();
  assert.ok(abierta.tab(abierta.guardar));
});

test("una lista larga sin botones recibe el foco, para recorrerla con las flechas", async () => {
  const lista = await hoja({ soloLista: true });
  assert.ok(lista.tab(lista.cerrar));
  assert.equal(lista.enfocado(), "cuerpo");
  assert.ok(lista.tab(lista.cuerpo));
  assert.equal(lista.enfocado(), "cerrar");
});

test("al cerrar, el foco vuelve a lo que abrió la hoja", async () => {
  const abierta = await hoja();
  abierta.tab(abierta.guardar);
  abierta.seDesmonta();
  assert.equal(abierta.enfocado(), "abre");
});
