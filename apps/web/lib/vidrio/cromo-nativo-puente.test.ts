/**
 * Regresion de IPAD-NAV-01 sobre el JS real de ios/App/App/CromoNativo.swift.
 *
 * Extrae `puenteJS` literal del archivo Swift y lo ejecuta en un DOM minimo
 * con `node:vm`:
 *   1) Cuando BottomNav, Header y GalleryTopBar tienen caja (movil / iPad
 *      vertical), reporta pestanas, acciones de cabecera y botones flotantes.
 *   2) Cuando quedan ocultos con `display: none` (sin client rects y con caja
 *      0x0 en `(0, 0)`, iPad horizontal / escritorio donde manda Sidebar),
 *      reporta `pestanas: null`, `cabecera: []` y `flotantes: []`, y nunca
 *      emite controles recortados en `(0, 0)`.
 *   3) Al rotar entre vertical -> horizontal -> vertical (`resize`), limpia
 *      `data-cromo-fila` y `style.transform` al ocultar y vuelve a reportar al
 *      mostrar, conservando `data-cromo-cabecera`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

interface Rectangulo {
  left: number;
  top: number;
  width: number;
  height: number;
}

class ElementoFalso {
  tagName: string;
  id = "";
  className = "";
  textContent = "";
  src: string | null = null;
  parentElement: ElementoFalso | null = null;
  children: ElementoFalso[] = [];
  style: Record<string, string> = {};
  attrs: Record<string, string> = {};
  rect: Rectangulo = { left: 0, top: 0, width: 0, height: 0 };
  visible = true;

  classList = {
    contains: (token: string) => this.className.split(/\s+/).includes(token),
  };

  constructor(tagName: string, attrs: Record<string, string> = {}, rect?: Rectangulo) {
    this.tagName = tagName.toUpperCase();
    this.attrs = { ...attrs };
    if (attrs.id) this.id = attrs.id;
    if (attrs.class) this.className = attrs.class;
    if (rect) this.rect = rect;
  }

  appendChild(child: ElementoFalso): ElementoFalso {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
  }

  getAttribute(name: string): string | null {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name]! : null;
  }

  hasAttribute(name: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.attrs, name);
  }

  removeAttribute(name: string): void {
    delete this.attrs[name];
  }

  closest(selector: string): ElementoFalso | null {
    if (coincideSimple(this, selector)) return this;
    return this.parentElement ? this.parentElement.closest(selector) : null;
  }

  getClientRects(): Rectangulo[] {
    if (!this.visible || this.rect.width <= 0 || this.rect.height <= 0) return [];
    return [this.rect];
  }

  getBoundingClientRect(): Rectangulo {
    if (!this.visible) return { left: 0, top: 0, width: 0, height: 0 };
    return { ...this.rect };
  }

  querySelectorAll(selectorList: string): ElementoFalso[] {
    const out: ElementoFalso[] = [];
    const recorrer = (nodo: ElementoFalso) => {
      for (const h of nodo.children) {
        if (coincideLista(h, selectorList)) out.push(h);
        recorrer(h);
      }
    };
    recorrer(this);
    return out;
  }

  querySelector(selectorList: string): ElementoFalso | null {
    return this.querySelectorAll(selectorList)[0] ?? null;
  }
}

function coincideSimple(el: ElementoFalso, sel: string): boolean {
  const s = sel.trim();
  if (!s) return false;
  if (s === '[data-cromo-cabecera]') return el.hasAttribute("data-cromo-cabecera");
  const tagMatch = s.match(/^[a-z]+/i);
  if (tagMatch && el.tagName !== tagMatch[0].toUpperCase()) return false;

  const classMatches = [...s.matchAll(/\.([a-z0-9_-]+)/gi)];
  for (const m of classMatches) {
    if (!el.classList.contains(m[1]!)) return false;
  }
  const attrMatches = [...s.matchAll(/\[([^\]=*^$]+)(?:(\^|\*)?="([^"]*)")?\]/g)];
  for (const [, name, op, val] of attrMatches) {
    const actual = el.getAttribute(name!);
    if (actual === null) return false;
    if (op === "^") {
      if (!actual.startsWith(val ?? "")) return false;
    } else if (op === "*") {
      if (!actual.includes(val ?? "")) return false;
    } else if (val !== undefined) {
      if (actual !== val) return false;
    }
  }
  return true;
}

function coincideSelector(el: ElementoFalso, selector: string): boolean {
  // Respeta espacios dentro de comillas, p. ej. nav[aria-label="Navegación principal"].
  const partes = selector.trim().match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
  const ultimo = partes[partes.length - 1];
  if (!ultimo || !coincideSimple(el, ultimo)) return false;
  let ancestro = el.parentElement;
  for (let i = partes.length - 2; i >= 0; i -= 1) {
    const parte = partes[i]!;
    while (ancestro && !coincideSimple(ancestro, parte)) {
      ancestro = ancestro.parentElement;
    }
    if (!ancestro) return false;
    ancestro = ancestro.parentElement;
  }
  return true;
}

function coincideLista(el: ElementoFalso, selectorList: string): boolean {
  return selectorList.split(",").some((sel) => coincideSelector(el, sel));
}

function extraerPuenteJS(): string {
  const swiftPath = path.resolve(__dirname, "..", "..", "ios", "App", "App", "CromoNativo.swift");
  const swift = readFileSync(swiftPath, "utf8");
  const inicio = swift.indexOf('private static let puenteJS = #"""');
  assert.ok(inicio >= 0, "CromoNativo.swift debe definir puenteJS");
  const cuerpoInicio = swift.indexOf("\n", inicio) + 1;
  const fin = swift.indexOf('"""#', cuerpoInicio);
  assert.ok(fin > cuerpoInicio, "CromoNativo.swift debe cerrar puenteJS");
  return swift.slice(cuerpoInicio, fin);
}

function montarPuente(inicialVisible: boolean) {
  const html = new ElementoFalso("html");
  const header = html.appendChild(new ElementoFalso("header"));
  const capsulaCabecera = header.appendChild(new ElementoFalso("span", { "data-cromo-cabecera": "" }));
  const btnRankings = capsulaCabecera.appendChild(
    new ElementoFalso("a", { "aria-label": "Rankings" }, { left: 260, top: 8, width: 40, height: 40 }),
  );
  const btnNotif = capsulaCabecera.appendChild(
    new ElementoFalso("a", { "aria-label": "Notificaciones" }, { left: 304, top: 8, width: 40, height: 40 }),
  );
  const btnMenu = capsulaCabecera.appendChild(
    new ElementoFalso("button", { "aria-label": "Menú de cuenta" }, { left: 348, top: 8, width: 40, height: 40 }),
  );

  const nav = html.appendChild(
    new ElementoFalso("nav", { "aria-label": "Navegación principal" }, { left: 20, top: 750, width: 350, height: 62 }),
  );
  const tabs = [
    new ElementoFalso("a", { id: "nav-inicio", "aria-label": "Inicio", "aria-current": "page" }, { left: 24, top: 756, width: 68, height: 50 }),
    new ElementoFalso("a", { id: "nav-buscar", "aria-label": "Buscar" }, { left: 92, top: 756, width: 68, height: 50 }),
    new ElementoFalso("a", { id: "nav-vender", "aria-label": "Vender" }, { left: 160, top: 756, width: 68, height: 50 }),
    new ElementoFalso("a", { id: "nav-chat", "aria-label": "Chat" }, { left: 228, top: 756, width: 68, height: 50 }),
    new ElementoFalso("a", { id: "nav-perfil", "aria-label": "Perfil" }, { left: 296, top: 756, width: 68, height: 50 }),
  ];
  const badgeChat = new ElementoFalso("span", { "aria-label": "2 mensajes sin leer" }, { left: 270, top: 758, width: 16, height: 16 });
  badgeChat.textContent = "2";
  tabs[3]!.appendChild(badgeChat);
  for (const tab of tabs) nav.appendChild(tab);

  const filaGaleria = html.appendChild(
    new ElementoFalso("div", { "data-cromo-galeria": "" }, { left: 0, top: 12, width: 390, height: 44 }),
  );
  const btnRegreso = filaGaleria.appendChild(
    new ElementoFalso("button", { class: "regresar-flotante", "aria-label": "Volver" }, { left: 16, top: 12, width: 44, height: 44 }),
  );
  const capsulaFav = filaGaleria.appendChild(
    new ElementoFalso("div", {}, { left: 282, top: 12, width: 92, height: 44 }),
  );
  const btnFav = capsulaFav.appendChild(
    new ElementoFalso("button", { "aria-pressed": "false", "aria-label": "Agregar a favoritos" }, { left: 284, top: 12, width: 44, height: 44 }),
  );
  const btnOpciones = capsulaFav.appendChild(
    new ElementoFalso("button", { "aria-label": "Mas opciones" }, { left: 330, top: 12, width: 44, height: 44 }),
  );

  const setVisible = (v: boolean) => {
    for (const el of [btnRankings, btnNotif, btnMenu, nav, ...tabs, filaGaleria, btnRegreso, btnFav, btnOpciones]) {
      el.visible = v;
    }
  };
  setVisible(inicialVisible);

  const mensajes: Array<Record<string, unknown>> = [];
  const listeners: Record<string, Array<() => void>> = {};
  const ctx: Record<string, unknown> = {
    location: { hostname: "vicinomarket.com" },
    document: {
      documentElement: html,
      createElement: (tag: string) => new ElementoFalso(tag),
      querySelectorAll: (sel: string) => html.querySelectorAll(sel),
      querySelector: (sel: string) => html.querySelector(sel),
      getElementById: (id: string) => html.querySelectorAll(`[id="${id}"]`)[0] ?? null,
    },
    MutationObserver: class {
      observe() {}
    },
    requestAnimationFrame: (fn: () => void) => fn(),
    addEventListener: (ev: string, fn: () => void) => {
      listeners[ev] ??= [];
      listeners[ev]!.push(fn);
    },
    scrollY: 120,
    webkit: {
      messageHandlers: {
        vicinoCromo: {
          postMessage: (json: string) => {
            mensajes.push(JSON.parse(json) as Record<string, unknown>);
          },
        },
      },
    },
  };
  ctx.window = ctx;

  vm.runInNewContext(extraerPuenteJS(), ctx);
  return {
    mensajes,
    setVisible,
    dispararResize: () => {
      for (const fn of listeners.resize ?? []) fn();
    },
    filaGaleria,
    capsulaCabecera,
  };
}

test("puenteJS: en movil / iPad vertical reporta barra, cabecera y flotantes con caja real", () => {
  const { mensajes } = montarPuente(true);
  assert.equal(mensajes.length, 1);
  const estado = mensajes[0]!;
  const pestanas = estado.pestanas as Array<{ id: string; activa: boolean; insignia: string | null }>;
  assert.equal(pestanas.length, 5);
  assert.equal(pestanas[0]?.id, "nav-inicio");
  assert.equal(pestanas[0]?.activa, true);
  assert.equal(pestanas[3]?.insignia, "2");

  const cabecera = estado.cabecera as Array<{ etiqueta: string; ancho: number; alto: number }>;
  assert.deepEqual(
    cabecera.map((a) => a.etiqueta),
    ["Rankings", "Notificaciones", "Menú de cuenta"],
  );
  assert.ok(cabecera.every((a) => a.ancho > 0 && a.alto > 0));

  const flotantes = estado.flotantes as Array<{ tipo: string; x: number; ancho: number; alto: number }>;
  assert.deepEqual(
    flotantes.map((f) => f.tipo),
    ["regreso", "favorito", "opciones"],
  );
  assert.ok(flotantes.every((f) => f.x > 0 && f.ancho > 0 && f.alto > 0));
});

test("puenteJS: con display:none (iPad horizontal / escritorio) apaga barra inferior, cabecera y regreso (sin 0,0)", () => {
  const { mensajes, capsulaCabecera } = montarPuente(false);
  assert.equal(mensajes.length, 1);
  const estado = mensajes[0]!;
  assert.equal(estado.pestanas, null);
  assert.deepEqual(estado.cabecera, []);
  assert.deepEqual(estado.flotantes, []);
  // Conserva data-cromo-cabecera para no dejar roto el vidrio web al rotar despues.
  assert.equal(capsulaCabecera.hasAttribute("data-cromo-cabecera"), true);
});

test("puenteJS: al rotar vertical -> horizontal -> vertical limpia y restaura controles nativos", () => {
  const { mensajes, setVisible, dispararResize, filaGaleria, capsulaCabecera } = montarPuente(true);
  assert.equal(mensajes.length, 1);
  assert.equal(filaGaleria.hasAttribute("data-cromo-fila"), true);

  setVisible(false);
  dispararResize();
  assert.equal(mensajes.length, 2);
  assert.equal(mensajes[1]?.pestanas, null);
  assert.deepEqual(mensajes[1]?.cabecera, []);
  assert.deepEqual(mensajes[1]?.flotantes, []);
  assert.equal(filaGaleria.hasAttribute("data-cromo-fila"), false);
  assert.equal(filaGaleria.style.transform, "");
  assert.equal(capsulaCabecera.hasAttribute("data-cromo-cabecera"), true);

  setVisible(true);
  dispararResize();
  assert.equal(mensajes.length, 3);
  assert.equal((mensajes[2]?.pestanas as unknown[]).length, 5);
  assert.equal((mensajes[2]?.cabecera as unknown[]).length, 3);
  assert.equal((mensajes[2]?.flotantes as unknown[]).length, 3);
  assert.equal(filaGaleria.hasAttribute("data-cromo-fila"), true);
});
