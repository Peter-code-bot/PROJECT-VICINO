/**
 * El botón «Reintentar» de los límites de error: app/error.tsx, app/global-error.tsx,
 * app/(account)/historial/review/error.tsx y app/(marketplace)/pagar/[orden]/error.tsx.
 *
 * Desde apps/web:
 *   node --import tsx --test app/limites-de-error.test.tsx
 *
 * Next 16.3 volvió estable `retry` y dejó de pasar `unstable_retry`: su límite
 * de error solo da `error`, `reset` y `retry`. app/error.tsx seguía leyendo
 * `unstable_retry`, así que el botón se quedaba sin onClick y no hacía nada.
 *
 * Por eso las props no se escriben a mano: salen del ErrorBoundaryHandler real
 * del Next instalado, el mismo que se las pasa al error.tsx en la app. Si otra
 * versión de Next las vuelve a cambiar, esta prueba falla en vez de dejar el
 * botón muerto.
 *
 * Y «Reintentar» tiene que volver a pedir la página al servidor (`retry`:
 * router.refresh() y luego reset), no solo volver a pintar lo que ya falló
 * (`reset`): las páginas lanzan desde el servidor cuando falla una
 * consulta, y con `reset` ese mismo error vuelve a salir.
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import React, { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ErrorInfo } from "next/error";
import { ErrorBoundaryHandler } from "next/dist/client/components/error-boundary";
import type { AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import ErrorDePagina from "@/app/error";
import ErrorDeTodo from "@/app/global-error";
import ReviewError from "@/app/(account)/historial/review/error";
import PagarError from "@/app/(marketplace)/pagar/[orden]/error";
import { cargarReal, espia } from "@/lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "@/lib/pruebas/pintar-cliente";

/** Un error.tsx: Next lo pinta con las props de su límite de error. */
type LimiteDeError = (props: ErrorInfo) => ReactNode;
type Elemento = ReactElement<Record<string, unknown>>;

/** Lo que hizo el límite de Next después de pulsar el botón. */
interface Efectos {
  /** Veces que se volvió a pedir la página al servidor (router.refresh). */
  refrescos: number;
  /** Cambios de estado del límite; `{ error: null }` es quitar el error. */
  estados: unknown[];
}

const ROUTER: AppRouterInstance = {
  back() {},
  forward() {},
  refresh() {},
  push() {},
  replace() {},
  prefetch() {},
  bfcacheId: "prueba",
};

const LIMITES: ReadonlyArray<readonly [string, LimiteDeError]> = [
  ["app/error.tsx", ErrorDePagina],
  ["app/global-error.tsx", ErrorDeTodo],
  ["app/(account)/historial/review/error.tsx", ReviewError],
  ["app/(marketplace)/pagar/[orden]/error.tsx", PagarError],
];

/** El primer elemento del árbol que cumple la condición, sin pintar componentes. */
function buscar(nodo: ReactNode, cumple: (elemento: Elemento) => boolean): Elemento | undefined {
  if (Array.isArray(nodo)) {
    for (const hijo of nodo) {
      const hallado = buscar(hijo, cumple);
      if (hallado) return hallado;
    }
    return undefined;
  }
  if (!isValidElement<Record<string, unknown>>(nodo)) return undefined;
  return cumple(nodo) ? nodo : buscar(nodo.props.children as ReactNode, cumple);
}

/** El texto de un nodo, sin etiquetas. */
function texto(nodo: ReactNode): string {
  if (typeof nodo === "string" || typeof nodo === "number") return String(nodo);
  if (Array.isArray(nodo)) return nodo.map(texto).join("");
  if (isValidElement<Record<string, unknown>>(nodo)) return texto(nodo.props.children as ReactNode);
  return "";
}

/**
 * El límite de error real de Next, ya caído con un error. Devuelve las props
 * con las que pinta el error.tsx, lo que hace el límite cuando se usan y las
 * que da si vuelve a caer.
 */
function caerEnElLimite(componente: LimiteDeError): { props: ErrorInfo; efectos: Efectos; volverACaer: () => ErrorInfo } {
  const efectos: Efectos = { refrescos: 0, estados: [] };
  const limite = new ErrorBoundaryHandler({ pathname: "/", errorComponent: componente, children: null });
  limite.context = {
    ...ROUTER,
    refresh() {
      efectos.refrescos += 1;
    },
  };
  // Sin React montado no hay a quién encolarle el cambio de estado: se anota.
  limite.setState = (estado: unknown) => {
    efectos.estados.push(estado);
  };
  const caer = () => {
    limite.state = { ...limite.state, ...ErrorBoundaryHandler.getDerivedStateFromError(new Error("prueba")) };
    const fallback = buscar(limite.render(), (elemento) => elemento.type === componente);
    assert.ok(fallback, "el límite de error de Next no pintó el error.tsx");
    return fallback.props as unknown as ErrorInfo;
  };
  return { props: caer(), efectos, volverACaer: caer };
}

/**
 * Pinta el error.tsx dentro de un render de React, para que sus hooks corran, y
 * devuelve el árbol que produce: con sus manejadores, que el HTML no lleva.
 */
function pintar(componente: LimiteDeError, props: ErrorInfo, reintentando = false): ReactNode {
  let arbol: ReactNode = null;
  // En el render de servidor no hay transiciones: aquí corre en el acto y `reintentando` dice si sigue en marcha.
  const transicion = mock.method(React, "useTransition", () => [reintentando, (accion: () => void) => accion()]);
  function Capturar() {
    arbol = componente(props);
    return null;
  }
  renderToStaticMarkup(
    <SearchParamsContext.Provider value={new URLSearchParams("sale=prueba&type=buyer_to_seller")}>
      <Capturar />
    </SearchParamsContext.Provider>,
  );
  transicion.mock.restore();
  return arbol;
}

for (const [ruta, componente] of LIMITES) {
  test(`${ruta}: «Reintentar» vuelve a pedir la página al servidor y quita el error`, () => {
    const { props, efectos } = caerEnElLimite(componente);
    const boton = buscar(
      pintar(componente, props),
      (elemento) => elemento.type === "button" && texto(elemento.props.children as ReactNode).trim() === "Reintentar",
    );
    assert.ok(boton, `${ruta} no tiene botón «Reintentar»`);
    const onClick = boton.props.onClick;
    assert.equal(typeof onClick, "function", `el «Reintentar» de ${ruta} no tiene onClick`);
    (onClick as () => void)();
    assert.equal(efectos.refrescos, 1, `el «Reintentar» de ${ruta} no volvió a pedir la página al servidor`);
    assert.deepEqual(efectos.estados, [{ error: null }], `el «Reintentar» de ${ruta} no quitó el error del límite`);
  });
}

for (const [ruta, componente] of LIMITES.slice(0, 3)) {
  test(`${ruta}: mientras vuelve a pedir la página dice «Reintentando…» y no se puede tocar otra vez`, () => {
    const { props, efectos } = caerEnElLimite(componente);
    const boton = (reintentando: boolean) => buscar(pintar(componente, props, reintentando), (elemento) => elemento.type === "button")!.props;
    assert.deepEqual([texto(boton(true).children as ReactNode), boton(true)["aria-disabled"]], ["Reintentando…", true]);
    assert.deepEqual([texto(boton(false).children as ReactNode), boton(false)["aria-disabled"]], ["Reintentar", false]);
    (boton(true).onClick as () => void)();
    assert.equal(efectos.refrescos, 0, "ya hay un reintento en marcha");
  });

  test(`${ruta}: «Reintentando…» se lee igual de bien que el botón y no pierde el foco`, () => {
    const { props } = caerEnElLimite(componente);
    const { className, disabled } = buscar(pintar(componente, props, true), (elemento) => elemento.type === "button")!.props;
    assert.equal(disabled, undefined, "desactivado soltaria el foco");
    assert.doesNotMatch(String(className), /opacity/);
  });
}

for (const [ruta] of LIMITES.filter(([, componente]) => componente !== ErrorDeTodo)) {
  test(`${ruta}: lo que la tumbó en el teléfono se reporta una vez; lo que ya reportó el servidor y un corte de red, no`, async () => {
    const reportarError = espia();
    const pintor = pintorDeCliente();
    const { react, correr } = conEfectos(pintor.react);
    const { default: Pantalla } = await cargarReal<{ default: (props: ErrorInfo) => unknown }>(ruta, {
      stubs: {
        react,
        "next/navigation": { useSearchParams: () => new URLSearchParams() },
        "@/lib/observability/reportar": { reportarError },
      },
    });
    const caer = (error: unknown) => {
      pintor.montar(Pantalla, { error, reset() {}, retry() {} }).arbol();
      correr();
    };
    const roto = new TypeError("x.map no es una función");
    caer(roto);
    caer(roto);
    caer(Object.assign(new Error("An error occurred in the Server Components render."), { digest: "1234567" }));
    caer(new TypeError("Failed to fetch"));
    assert.deepEqual(reportarError.llamadas, [[roto, { tags: { action: "pantallaDeError" } }]]);
  });
}

// Sale cuando falló el marco entero: ahí no hay proveedores, ni hojas de estilo, ni el enrutador que mueve los enlaces.
test("app/global-error.tsx: pintada sola dice lo mismo que app/error.tsx, en español, y deja ir al inicio", () => {
  const { props } = caerEnElLimite(ErrorDeTodo);
  const html = renderToStaticMarkup(<ErrorDeTodo {...props} />);
  assert.match(html, /^<html lang="es"/);
  const dice = (marcado: string) => marcado.replace(/<title>.*?<\/title>/, "").replace(/<[^>]+>/g, "|").split("|").filter(Boolean);
  assert.deepEqual(dice(html), [...dice(renderToStaticMarkup(<ErrorDePagina {...props} />)), "Ir al inicio"]);
  assert.match(html, /<a href="\/"[^>]*>Ir al inicio<\/a>/);
  assert.match(html, /<meta name="viewport" content="width=device-width/, "sin él, el teléfono la pinta como en una computadora");
  assert.doesNotMatch(html, /class=|var\(--/, "las clases y los colores de la app viven en hojas que quizá no cargaron");
  assert.equal(html.match(/min-height:48px/g)?.length, 2, "los dos se pueden tocar");
});

// React monta otra vez el error.tsx cada vez que el límite vuelve a caer, así que lo que recordaba se pierde: lo que
// dice que ya se había reintentado es el `retry`, que es el mismo mientras siga el mismo límite.
test("app/(marketplace)/pagar/[orden]/error.tsx: si vuelve a fallar tras «Reintentar», lo dice; en otro pago empieza de cero", () => {
  const dice = (props: ErrorInfo) => texto(buscar(pintar(PagarError, props), (elemento) => elemento.type === "p")?.props.children as ReactNode);
  const reintentar = (props: ErrorInfo) => {
    const boton = buscar(pintar(PagarError, props), (elemento) => elemento.type === "button");
    (boton?.props.onClick as () => void)();
  };
  const { props, volverACaer } = caerEnElLimite(PagarError);
  assert.match(dice(props), /^Intenta de nuevo\./);
  assert.match(dice(volverACaer()), /^Intenta de nuevo\./, "nadie ha reintentado todavía");
  reintentar(props);
  assert.match(dice(volverACaer()), /^Sigue sin cargar\./);
  assert.match(dice(caerEnElLimite(PagarError).props), /^Intenta de nuevo\./, "el límite de otro pago es otro");
});
