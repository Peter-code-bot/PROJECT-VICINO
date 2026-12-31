/**
 * En una ventana propia el foco entra al abrir, no se sale con Tab y al cerrar vuelve a donde estaba. Con el dedo no se
 * nota: ni sale el teclado ni se pinta un recuadro.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cargarReal, WEB } from "../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../lib/pruebas/pintar-cliente";

type Pagina = { activo: Nodo };

/** Lo justo de un elemento: quién lo contiene, si se ve y si tiene el foco. */
class Nodo {
  isConnected = true;
  visible = true;
  localName = "button";
  type = "";
  name = "";
  checked = false;
  tabIndex = 0;
  style: Record<string, string> = {};
  hijos: Nodo[] = [];
  conAnillo = false;
  constructor(readonly nombre: string, readonly pagina: Pagina, extra: Partial<Nodo> = {}) { Object.assign(this, extra); }
  con(...hijos: Nodo[]) { this.hijos = hijos; return this; }
  contains(otro: Nodo | null): boolean { return otro === this || this.hijos.some((hijo) => hijo.contains(otro)); }
  focus() { this.pagina.activo = this; }
  getClientRects() { return this.visible ? [{}] : []; }
  matches(selector: string) { return selector === ":focus-visible" && this.conAnillo; }
  addEventListener(_: string, oyente: () => void) { this.alPerderlo = oyente; }
  alPerderlo?: () => void;
  querySelectorAll() { return this.hijos; }
}

interface Opciones { dedo?: boolean; conAnillo?: boolean; desde?: Partial<Nodo>; dentro?: (nuevo: (nombre: string, extra?: Partial<Nodo>) => Nodo) => Nodo[] }

async function ventana({ dedo = false, conAnillo = false, desde = {}, dentro }: Opciones = {}) {
  const pagina = {} as Pagina;
  const nuevo = (nombre: string, extra?: Partial<Nodo>) => new Nodo(nombre, pagina, extra);
  const body = nuevo("body", { localName: "body" });
  const abre = nuevo("abre", desde);
  const hijos = dentro?.(nuevo) ?? [nuevo("cerrar"), nuevo("nota"), nuevo("guardar"), nuevo("oculto", { visible: false })];
  const panel = nuevo("panel", { localName: "div", conAnillo }).con(...hijos);
  let capas = [nuevo("menú"), panel];
  pagina.activo = abre;
  const oyentes = new Set<(evento: object) => void>();
  const luego: Array<() => void> = [];
  const pintor = pintorDeCliente();
  const efectos = conEfectos(pintor.react);
  const { useFocoEnVentana } = await cargarReal<{ useFocoEnVentana: (abierta: boolean, ref: object) => void }>("hooks/use-foco-en-ventana.ts", {
    stubs: { react: efectos.react },
    globales: {
      HTMLElement: Nodo,
      setTimeout: (hacer: () => void) => luego.push(hacer),
      getComputedStyle: () => ({ borderRadius: "24px" }),
      matchMedia: (consulta: string) => ({ matches: consulta === "(pointer: coarse)" && dedo }),
      document: {
        body,
        get activeElement() { return pagina.activo; },
        querySelectorAll: () => capas,
        addEventListener: (_: string, oyente: (evento: object) => void) => oyentes.add(oyente),
        removeEventListener: (_: string, oyente: (evento: object) => void) => oyentes.delete(oyente),
      },
    },
  });
  const ref = { current: panel };
  const props = { abierta: true };
  const pintada = pintor.montar(({ abierta }: typeof props) => useFocoEnVentana(abierta, ref), props);
  const pintar = () => { pintada.arbol(); efectos.correr(); };
  return {
    abre, panel, body, nuevo, pintar, oyentes,
    hijo: (nombre: string) => hijos.find((hijo) => hijo.nombre === nombre)!,
    enfocado: () => pagina.activo.nombre,
    encima: (capa: Nodo) => { capas = [...capas, capa]; },
    /** Tab desde `origen`. Si la ventana no decide, el navegador lo deja en `sigue`. */
    tab: (origen: Nodo, { shiftKey = false, sigue }: { shiftKey?: boolean; sigue?: Nodo } = {}) => {
      origen.focus();
      let decide = false;
      for (const oyente of oyentes) oyente({ key: "Tab", shiftKey, defaultPrevented: false, preventDefault: () => { decide = true; } });
      if (!decide) sigue?.focus();
      for (const hacer of luego.splice(0)) hacer();
      return decide;
    },
    /** Se cierra. Lo de dentro se va de la página, y con ello el foco, salvo que la ventana siga ahí mientras sale. */
    cerrar: ({ sigueAhi = false } = {}) => {
      props.abierta = false;
      if (!sigueAhi && panel.contains(pagina.activo)) body.focus();
      pintar();
    },
  };
}

test("al abrir, el foco entra a la ventana y no a un campo: no sale el teclado", async () => {
  const v = await ventana();
  v.pintar();
  assert.equal(v.enfocado(), "panel");
  assert.equal(v.panel.tabIndex, -1);
  assert.equal(v.panel.style.outline, "none", "sin recuadro alrededor de la ventana");
  assert.equal(v.panel.style.borderRadius, undefined);
});

test("si llega con el anillo del teclado, las esquinas de la ventana no cambian mientras tiene el foco", async () => {
  const v = await ventana({ conAnillo: true });
  v.pintar();
  assert.equal(v.panel.style.borderRadius, "24px");
  v.hijo("nota").focus();
  v.panel.alPerderlo?.();
  assert.equal(v.panel.style.borderRadius, "");
});

test("si un campo de la ventana ya tomó el foco, se queda ahí", async () => {
  const v = await ventana();
  v.hijo("nota").focus();
  v.pintar();
  assert.equal(v.enfocado(), "nota");
});

test("Tab da la vuelta dentro, en los dos sentidos, sin contar lo oculto", async () => {
  const v = await ventana();
  v.pintar();
  assert.ok(v.tab(v.hijo("guardar")));
  assert.equal(v.enfocado(), "cerrar");
  assert.ok(v.tab(v.hijo("cerrar"), { shiftKey: true }));
  assert.equal(v.enfocado(), "guardar");
  assert.ok(v.tab(v.panel, { shiftKey: true }), "recién abierta");
  assert.equal(v.enfocado(), "guardar");
  assert.equal(v.tab(v.hijo("nota"), { sigue: v.hijo("guardar") }), false, "en medio, el navegador sigue su orden");
  assert.equal(v.enfocado(), "guardar");
});

test("si el foco quedó atrás, Tab lo mete; y sin nada que enfocar, no se sale", async () => {
  const v = await ventana();
  v.pintar();
  assert.ok(v.tab(v.abre));
  assert.equal(v.enfocado(), "cerrar");
  const vacia = await ventana({ dentro: () => [] });
  vacia.pintar();
  assert.ok(vacia.tab(vacia.panel));
  assert.equal(vacia.enfocado(), "panel");
});

test("un grupo de opciones cuenta como una sola parada, como en el navegador", async () => {
  const v = await ventana({
    dentro: (nuevo) => [
      ...["spam", "fraude", "otro"].map((nombre) => nuevo(nombre, { localName: "input", type: "radio", name: "motivo", checked: nombre === "fraude" })),
      nuevo("cancelar"),
    ],
  });
  v.pintar();
  assert.ok(v.tab(v.hijo("fraude"), { shiftKey: true }), "desde la elegida, aunque no sea la primera");
  assert.equal(v.enfocado(), "cancelar");
  assert.ok(v.tab(v.hijo("cancelar")));
  assert.equal(v.enfocado(), "fraude", "vuelve a la elegida");
});

test("los controles de un video se recorren enteros, y al salir de ellos el foco vuelve", async () => {
  const v = await ventana({ dentro: (nuevo) => [nuevo("cerrar"), nuevo("video", { localName: "video" })] });
  v.pintar();
  assert.equal(v.tab(v.hijo("video"), { sigue: v.hijo("video") }), false);
  assert.equal(v.enfocado(), "video");
  v.tab(v.hijo("video"), { sigue: v.abre });
  assert.equal(v.enfocado(), "cerrar");
});

test("con otra ventana encima, el Tab es de esa", async () => {
  const v = await ventana();
  v.pintar();
  const aceptar = v.nuevo("aceptar");
  v.encima(v.nuevo("recorte").con(aceptar));
  assert.equal(v.tab(aceptar), false);
  assert.equal(v.enfocado(), "aceptar", "no se lo quita");
});

test("al cerrar, el foco vuelve a lo que la abrió, también si la ventana tarda en salir", async () => {
  for (const sigueAhi of [false, true]) {
    const v = await ventana();
    v.pintar();
    v.hijo("guardar").focus();
    v.cerrar({ sigueAhi });
    assert.equal(v.enfocado(), "abre");
    assert.equal(v.oyentes.size, 0);
  }
});

test("al cerrar no le quita el foco a quien ya lo tomó, ni se lo da a algo que ya no está", async () => {
  const otra = await ventana();
  otra.pintar();
  otra.nuevo("siguiente ventana").focus();
  otra.cerrar();
  assert.equal(otra.enfocado(), "siguiente ventana");
  const ida = await ventana();
  ida.pintar();
  ida.abre.isConnected = false;
  ida.cerrar();
  assert.equal(ida.enfocado(), "body");
});

test("con el dedo no vuelve a un campo de texto, que sacaría el teclado; con teclado sí", async () => {
  for (const dedo of [true, false]) {
    const v = await ventana({ dedo, desde: { localName: "input", type: "text" } });
    v.pintar();
    v.cerrar();
    assert.equal(v.enfocado(), dedo ? "body" : "abre");
  }
});

/** Ventana -> cuándo está abierta. El ref va en el mismo elemento que lleva role="dialog". */
const VENTANAS: Record<string, string> = {
  "components/product/appointment-scheduler.tsx": "open",
  "components/product/product-gallery.tsx": "lightbox !== null",
  "components/moderation/report-modal.tsx": "open",
  "components/comunidades/fundar-drawer.tsx": "mounted",
  "components/comunidades/comunidad-miembros-drawer.tsx": "mounted",
  "components/comunidades/post-card.tsx": "abierta !== null",
  "components/comunidades/admin/mover-centro-sheet.tsx": "mounted && open",
  "components/product/product-media-cropper.tsx": "mounted && open && !!mediaSrc",
  "components/profile/avatar-cropper-modal.tsx": "mounted && open && !!imageSrc",
  "app/(marketplace)/chat/[id]/message-photos.tsx": "abierta !== null",
  "components/solicitudes/create-request-drawer.tsx": "mounted",
  "components/shared/filtro-categorias-drawer.tsx": "abierto",
};

for (const [archivo, cuando] of Object.entries(VENTANAS)) {
  test(`${archivo} guarda el foco mientras está abierta`, () => {
    const codigo = readFileSync(path.join(WEB, archivo), "utf8");
    assert.ok(codigo.includes(`useFocoEnVentana(${cuando}, ventanaRef);`), "llama a la pieza");
    const dialogos = codigo.match(/<[\w.]+\s(?:(?!<)[\s\S])*?role="dialog"/g) ?? [];
    assert.equal(dialogos.length, 1);
    assert.match(dialogos[0]!, /\sref=\{ventanaRef\}/);
  });
}
