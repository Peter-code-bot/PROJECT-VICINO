/**
 * El botón «Reintentar» de los límites de error: app/error.tsx,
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
import { test } from "node:test";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ErrorInfo } from "next/error";
import { ErrorBoundaryHandler } from "next/dist/client/components/error-boundary";
import type { AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import ErrorDePagina from "@/app/error";
import ReviewError from "@/app/(account)/historial/review/error";
import PagarError from "@/app/(marketplace)/pagar/[orden]/error";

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
 * con las que pinta el error.tsx y lo que hace el límite cuando se usan.
 */
function caerEnElLimite(componente: LimiteDeError): { props: ErrorInfo; efectos: Efectos } {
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
  limite.state = { ...limite.state, ...ErrorBoundaryHandler.getDerivedStateFromError(new Error("prueba")) };
  const fallback = buscar(limite.render(), (elemento) => elemento.type === componente);
  assert.ok(fallback, "el límite de error de Next no pintó el error.tsx");
  return { props: fallback.props as unknown as ErrorInfo, efectos };
}

/**
 * Pinta el error.tsx dentro de un render de React, para que sus hooks corran, y
 * devuelve el árbol que produce: con sus manejadores, que el HTML no lleva.
 */
function pintar(componente: LimiteDeError, props: ErrorInfo): ReactNode {
  let arbol: ReactNode = null;
  function Capturar() {
    arbol = componente(props);
    return null;
  }
  renderToStaticMarkup(
    <SearchParamsContext.Provider value={new URLSearchParams("sale=prueba&type=buyer_to_seller")}>
      <Capturar />
    </SearchParamsContext.Provider>,
  );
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
