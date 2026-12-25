/**
 * El ajuste de foco de OnboardingViewport, en su sitio de llamada.
 *
 * Cuando cambia la altura visible (teclado, barra del navegador), el armazón del
 * registro sube el campo enfocado para que el teclado no lo tape. Lo hacía con
 * cualquier `input`: también con los radios y las casillas, que no abren
 * teclado. Esos llevan `sr-only` (position: absolute) y dentro de la lista no
 * tenían un ancestro posicionado (hoy la lista lo es), así que su caja no seguía
 * al scroll: el ajuste la veía siempre «debajo» y mandaba la lista hacia el
 * fondo. El PR #96 lo midió en Chromium: unos 1000 px en «¿Qué vendes?» y 210 px
 * en los métodos de pago.
 *
 * Aquí se carga el onboarding-shell.tsx real y se corren sus dos efectos con una
 * ventana y un documento de mentira. Sin navegador no hay layout: la geometría
 * es un modelo (ver `Lista` y `Elemento`), la decisión es la del archivo.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal } from "../../lib/pruebas/cargar-real";
import { abreTeclado } from "../../lib/onboarding/abre-teclado";

interface Caja {
  top: number;
  bottom: number;
}

const ENCABEZADO_PX = 64;
const PIE_PX = 137;
const CONTENIDO_PX = 2700;

/** `[data-onboarding-scroll]`: va del encabezado al pie y encoge con la altura visible. */
class Lista {
  private desplazado = 0;

  constructor(private readonly altoVisible: () => number) {}

  getBoundingClientRect(): Caja {
    return { top: ENCABEZADO_PX, bottom: this.altoVisible() - PIE_PX };
  }

  get scrollTop(): number {
    return this.desplazado;
  }

  // Como en el navegador: no baja de 0 ni pasa del final del contenido.
  set scrollTop(valor: number) {
    const { top, bottom } = this.getBoundingClientRect();
    this.desplazado = Math.min(Math.max(0, valor), Math.max(0, CONTENIDO_PX - (bottom - top)));
  }
}

interface OpcionesElemento {
  type?: string;
  lista?: Lista | null;
  /** Distancia del inicio del contenido de la lista al borde superior del elemento. */
  y?: number;
  alto?: number;
  /** Falso para un `sr-only` sin ancestro posicionado: su caja no se mueve con la lista. */
  sigueAlScroll?: boolean;
}

/** Lo que el armazón lee de `document.activeElement`. */
class Elemento {
  readonly type: string | undefined;
  readonly readOnly = false;
  readonly inputMode = "";
  readonly isContentEditable = false;
  private readonly lista: Lista | null;
  private readonly y: number;
  private readonly alto: number;
  private readonly sigueAlScroll: boolean;

  constructor(readonly localName: string, { type, lista = null, y = 0, alto = 48, sigueAlScroll = true }: OpcionesElemento = {}) {
    this.type = type;
    this.lista = lista;
    this.y = y;
    this.alto = alto;
    this.sigueAlScroll = sigueAlScroll;
  }

  // Solo los selectores que un ajuste de foco necesita; otro cualquiera es un error de la prueba.
  matches(selector: string): boolean {
    return selector.split(",").some((parte) => {
      const simple = parte.trim();
      if (simple === ":disabled") return false;
      if (simple === "[contenteditable='true']") return this.isContentEditable;
      if (/^[a-z]+$/.test(simple)) return this.localName === simple;
      throw new Error(`El doble no entiende el selector «${simple}»`);
    });
  }

  closest(selector: string): Lista | null {
    if (selector !== "[data-onboarding-scroll]") throw new Error(`El doble no entiende closest(«${selector}»)`);
    return this.lista;
  }

  getBoundingClientRect(): Caja {
    const top = ENCABEZADO_PX + this.y - (this.sigueAlScroll ? (this.lista?.scrollTop ?? 0) : 0);
    return { top, bottom: top + this.alto };
  }
}

/** useState y useEffect con dependencias, lo justo para montar el armazón y repintarlo. */
function reactDePrueba() {
  const estados: unknown[] = [];
  const efectos: Array<{ deps?: readonly unknown[]; limpiar?: (() => void) | void; pendiente?: () => (() => void) | void }> = [];
  let turnoDeEstado = 0;
  let turnoDeEfecto = 0;
  let sucio = false;

  const react = {
    useState: (inicial: unknown) => {
      const numero = turnoDeEstado;
      turnoDeEstado += 1;
      if (numero >= estados.length) estados.push(typeof inicial === "function" ? inicial() : inicial);
      const poner = (valor: unknown) => {
        const nuevo = typeof valor === "function" ? valor(estados[numero]) : valor;
        // Como React: con el mismo valor no hay otra pintada.
        if (Object.is(nuevo, estados[numero])) return;
        estados[numero] = nuevo;
        sucio = true;
      };
      return [estados[numero], poner];
    },
    useRef: (inicial: unknown) => react.useState(() => ({ current: inicial }))[0],
    useId: () => "id",
    useEffect: (efecto: () => (() => void) | void, deps?: readonly unknown[]) => {
      const numero = turnoDeEfecto;
      turnoDeEfecto += 1;
      const previo = efectos[numero];
      const cambio = !previo || !deps || !previo.deps || deps.length !== previo.deps.length
        || deps.some((dep, indice) => !Object.is(dep, previo.deps?.[indice]));
      efectos[numero] = { deps, limpiar: previo?.limpiar, pendiente: cambio ? efecto : undefined };
    },
  };

  /** Pinta y corre los efectos cuyas dependencias cambiaron, hasta que el estado se asienta. */
  const pintar = (componente: () => unknown) => {
    do {
      sucio = false;
      turnoDeEstado = 0;
      turnoDeEfecto = 0;
      componente();
      const cambiados = efectos.filter((efecto) => efecto.pendiente);
      for (const efecto of cambiados) efecto.limpiar?.();
      for (const efecto of cambiados) {
        efecto.limpiar = efecto.pendiente?.();
        efecto.pendiente = undefined;
      }
    } while (sucio);
  };

  return { react, pintar };
}

interface OpcionesMontar {
  alto?: number;
  /** Sustituye al abreTeclado real, para ver que el armazón le pregunta y le hace caso. */
  responde?: (elemento: unknown) => boolean;
}

async function montar({ alto: altoInicial = 844, responde }: OpcionesMontar = {}) {
  let alto = altoInicial;
  const oyentes = new Set<() => void>();
  const cuadros = new Map<number, () => void>();
  let siguienteCuadro = 1;
  const escucha = {
    addEventListener: (tipo: string, oyente: () => void) => {
      if (tipo === "resize") oyentes.add(oyente);
    },
    removeEventListener: (_tipo: string, oyente: () => void) => {
      oyentes.delete(oyente);
    },
  };
  const ventana = {
    visualViewport: { get height() { return alto; }, scale: 1, ...escucha },
    get innerHeight() { return alto; },
    ...escucha,
    requestAnimationFrame: (cuadro: () => void) => {
      cuadros.set(siguienteCuadro, cuadro);
      siguienteCuadro += 1;
      return siguienteCuadro - 1;
    },
    cancelAnimationFrame: (id: number) => {
      cuadros.delete(id);
    },
  };
  const documento: { activeElement: Elemento | null } = { activeElement: null };
  const preguntados: unknown[] = [];
  const { react, pintar } = reactDePrueba();

  const { OnboardingViewport } = await cargarReal<{ OnboardingViewport: (props: { children: unknown }) => unknown }>(
    "components/onboarding/onboarding-shell.tsx",
    {
      stubs: {
        react,
        ...(responde && {
          "@/lib/onboarding/abre-teclado": {
            abreTeclado: (elemento: unknown) => {
              preguntados.push(elemento);
              return responde(elemento);
            },
          },
        }),
      },
      // Link, el icono y el botón no pintan nada aquí: solo importa OnboardingViewport.
      aislarEntrada: { reales: ["@/lib/onboarding/abre-teclado"] },
      // HTMLElement, por si el armazón comprueba `instanceof` antes de decidir.
      globales: { window: ventana, document: documento, HTMLElement: Elemento },
    },
  );

  const correrCuadros = () => {
    const pendientes = [...cuadros.values()];
    cuadros.clear();
    for (const cuadro of pendientes) cuadro();
  };
  const repintar = () => {
    pintar(() => OnboardingViewport({ children: null }));
    correrCuadros();
  };
  repintar();

  return {
    lista: new Lista(() => alto),
    preguntados,
    enfocar: (elemento: Elemento | null) => {
      documento.activeElement = elemento;
    },
    /** El teclado (o la barra del navegador) cambia la altura visible y pasa un frame. */
    cambiarAlto: (nuevo: number) => {
      alto = nuevo;
      for (const oyente of [...oyentes]) oyente();
      repintar();
    },
  };
}

const ALTO_COMPLETO = 844;
const ALTO_CON_TECLADO = 560;

const seVeEntero = (elemento: Elemento, lista: Lista) => {
  const caja = elemento.getBoundingClientRect();
  const limites = lista.getBoundingClientRect();
  return caja.top >= limites.top && caja.bottom <= limites.bottom;
};

test("el doble de elemento responde a abreTeclado como un campo o un radio de verdad", () => {
  assert.equal(abreTeclado(new Elemento("input", { type: "text" })), true, "campo de texto");
  assert.equal(abreTeclado(new Elemento("textarea", { type: "textarea" })), true, "textarea");
  assert.equal(abreTeclado(new Elemento("input", { type: "radio" })), false, "radio");
  assert.equal(abreTeclado(new Elemento("input", { type: "checkbox" })), false, "casilla");
});

for (const [nombre, localName, type] of [
  ["un campo de texto", "input", "text"],
  ["un textarea", "textarea", "textarea"],
] as const) {
  test(`${nombre} que el teclado taparía sube hasta verse entero`, async () => {
    const pantalla = await montar();
    const campo = new Elemento(localName, { type, lista: pantalla.lista, y: 500 });
    pantalla.enfocar(campo);
    assert.equal(seVeEntero(campo, pantalla.lista), true, "antes del teclado se ve");

    pantalla.cambiarAlto(ALTO_CON_TECLADO);

    assert.ok(pantalla.lista.scrollTop > 0, "la lista subió");
    assert.equal(seVeEntero(campo, pantalla.lista), true, "con el teclado abierto se sigue viendo");
  });
}

for (const [nombre, type] of [["un radio", "radio"], ["una casilla", "checkbox"]] as const) {
  for (const [donde, sigueAlScroll] of [["sr-only fuera del flujo de la lista", false], ["dentro del flujo de la lista", true]] as const) {
    test(`con el foco en ${nombre} (${donde}), que baje la altura no mueve la lista`, async () => {
      const pantalla = await montar();
      // La persona bajó la lista hasta una opción de la mitad inferior y la tocó.
      pantalla.lista.scrollTop = 1300;
      pantalla.enfocar(new Elemento("input", { type, lista: pantalla.lista, y: 1800, alto: sigueAlScroll ? 20 : 1, sigueAlScroll }));

      pantalla.cambiarAlto(ALTO_CON_TECLADO);

      assert.equal(pantalla.lista.scrollTop, 1300, `la lista se movió ${pantalla.lista.scrollTop - 1300} px por un control que no abre teclado`);
    });
  }
}

test("con el foco en un radio tampoco se mueve cuando la altura crece (se cierra el teclado del campo anterior)", async () => {
  const pantalla = await montar({ alto: ALTO_CON_TECLADO });
  pantalla.lista.scrollTop = 1300;
  pantalla.enfocar(new Elemento("input", { type: "radio", lista: pantalla.lista, y: 1800, alto: 1, sigueAlScroll: false }));

  pantalla.cambiarAlto(ALTO_COMPLETO);

  assert.equal(pantalla.lista.scrollTop, 1300, `la lista se movió ${pantalla.lista.scrollTop - 1300} px por un control que no abre teclado`);
});

test("el armazón le pregunta a abreTeclado por el elemento enfocado y le hace caso", async () => {
  // Al revés que el ayudante real, para que solo cuente lo que conteste.
  const pantalla = await montar({ responde: (elemento) => (elemento as Elemento).type === "radio" });

  const campo = new Elemento("input", { type: "text", lista: pantalla.lista, y: 500 });
  pantalla.enfocar(campo);
  pantalla.cambiarAlto(ALTO_CON_TECLADO);
  assert.equal(pantalla.preguntados.at(-1), campo, "preguntó por el campo enfocado");
  assert.equal(pantalla.lista.scrollTop, 0, "contestó que no abre teclado: no se mueve");

  const radio = new Elemento("input", { type: "radio", lista: pantalla.lista, y: 500 });
  pantalla.enfocar(radio);
  pantalla.cambiarAlto(ALTO_COMPLETO);
  pantalla.cambiarAlto(ALTO_CON_TECLADO);
  assert.equal(pantalla.preguntados.at(-1), radio, "preguntó por el radio enfocado");
  assert.ok(pantalla.lista.scrollTop > 0, "contestó que sí abre teclado: se ajusta");
});

test("sin nada enfocado, o con el foco fuera de la lista, no hay nada que mover", async () => {
  const pantalla = await montar();
  pantalla.lista.scrollTop = 300;

  pantalla.enfocar(null);
  pantalla.cambiarAlto(ALTO_CON_TECLADO);
  assert.equal(pantalla.lista.scrollTop, 300, "sin foco");

  // Un campo que no está dentro de [data-onboarding-scroll].
  pantalla.enfocar(new Elemento("input", { type: "text", lista: null, y: 900 }));
  pantalla.cambiarAlto(ALTO_COMPLETO);
  pantalla.cambiarAlto(ALTO_CON_TECLADO);
  assert.equal(pantalla.lista.scrollTop, 300, "foco fuera de la lista");
});
