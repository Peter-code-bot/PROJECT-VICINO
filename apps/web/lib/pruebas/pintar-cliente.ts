/**
 * Toca los botones de un componente de cliente sin navegador.
 *
 * En el repo no hay jsdom, y renderToStaticMarkup solo da el HTML inicial: ahi
 * no hay nada que tocar. Aqui el componente, cargado con cargarReal y con el
 * `react` de este pintor como stub, se llama como una funcion: unos hooks
 * minimos guardan su estado entre pintadas y los botones se buscan en el arbol
 * que devuelve.
 *
 * Solo ve lo que pinta el propio componente: los hijos no se ejecutan y
 * useEffect no corre.
 */
import { buscarElementos } from "./cargar-real";

export interface ComponentePintado {
  arbol(): unknown;
  /** El nombre de cada boton, en orden: su aria-label o, si no tiene, su texto. */
  botones(): string[];
  /** Toca el boton con ese nombre y espera a lo que ponga en marcha. */
  tocar(nombre: string): Promise<void>;
}

export interface PintorDeCliente {
  /** Va en `stubs.react` de cargarReal. */
  react: Record<string, unknown>;
  montar<P>(componente: (props: P) => unknown, props: P): ComponentePintado;
}

/** El texto de un nodo tal como se lee, sin lo que pinten sus componentes. */
export function textoDe(nodo: unknown): string {
  if (typeof nodo === "string" || typeof nodo === "number") return String(nodo);
  if (Array.isArray(nodo)) return nodo.map(textoDe).join("");
  if (typeof nodo === "object" && nodo !== null && "props" in nodo) {
    return textoDe((nodo as { props?: { children?: unknown } }).props?.children);
  }
  return "";
}

export function pintorDeCliente(): PintorDeCliente {
  // Como en React, cada hook se reconoce por su orden dentro de la pintada.
  const casillas = new Map<number, unknown>();
  let turno = 0;
  let enMarcha: Promise<unknown>[] = [];

  const casilla = (inicial: () => unknown): number => {
    const numero = turno;
    turno += 1;
    if (!casillas.has(numero)) casillas.set(numero, inicial());
    return numero;
  };

  const react = {
    useState: (inicial: unknown) => {
      const numero = casilla(() => (typeof inicial === "function" ? inicial() : inicial));
      const cambiar = (valor: unknown) => {
        casillas.set(numero, typeof valor === "function" ? valor(casillas.get(numero)) : valor);
      };
      return [casillas.get(numero), cambiar];
    },
    useRef: (inicial: unknown) => casillas.get(casilla(() => ({ current: inicial }))),
    useEffect: () => {},
    useTransition: () => [
      false,
      (accion: () => unknown) => {
        enMarcha = [...enMarcha, Promise.resolve(accion())];
      },
    ],
  };

  return {
    react,
    montar: (componente, props) => {
      const arbol = () => {
        turno = 0;
        return componente(props);
      };
      const botones = () =>
        buscarElementos(arbol(), "button").map((boton) => ({
          nombre: String(boton.props?.["aria-label"] ?? textoDe(boton)).trim(),
          desactivado: boton.props?.disabled === true,
          alTocar: boton.props?.onClick as (() => unknown) | undefined,
        }));

      return {
        arbol,
        botones: () => botones().map((boton) => boton.nombre),
        tocar: async (nombre) => {
          const boton = botones().find((candidato) => candidato.nombre === nombre);
          if (!boton) throw new Error(`No hay un boton «${nombre}»: ${botones().map((b) => b.nombre).join(" · ")}`);
          if (boton.desactivado) throw new Error(`El boton «${nombre}» esta desactivado`);
          await boton.alTocar?.();
          const pendientes = enMarcha;
          enMarcha = [];
          await Promise.all(pendientes);
        },
      };
    },
  };
}

/**
 * Esos mismos ganchos mas useCallback y useEffect, para lo que pide datos al pintarse.
 * Como en React, un efecto solo vuelve a correr si cambio algo de lo que mira; aqui,
 * cuando la prueba llama a `correr`, despues de pintar. `salir` es quitar el componente.
 */
export function conEfectos(react: Record<string, unknown>) {
  const pendientes: Array<() => void> = [];
  const corridos = new Set<Puesto>();
  type Puesto = { mira?: readonly unknown[]; valor?: unknown; quitar?: unknown };
  const puesto = () => (react.useRef as (inicial: Puesto) => { current: Puesto })({}).current;
  const cambio = (antes: Puesto, mira?: readonly unknown[]) => {
    const igual = antes.mira !== undefined && mira?.every((valor, i) => Object.is(valor, antes.mira![i]));
    antes.mira = mira;
    return !igual;
  };
  return {
    react: {
      ...react,
      useCallback: (funcion: unknown, mira?: readonly unknown[]) => {
        const este = puesto();
        if (cambio(este, mira)) este.valor = funcion;
        return este.valor;
      },
      useEffect: (efecto: () => unknown, mira?: readonly unknown[]) => {
        const este = puesto();
        if (!cambio(este, mira)) return;
        pendientes.push(() => {
          if (typeof este.quitar === "function") este.quitar();
          este.quitar = efecto();
          corridos.add(este);
        });
      },
    },
    correr: () => pendientes.splice(0).forEach((efecto) => efecto()),
    salir: () => {
      for (const { quitar } of corridos) if (typeof quitar === "function") quitar();
      corridos.clear();
    },
  };
}
