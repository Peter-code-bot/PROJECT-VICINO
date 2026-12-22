/**
 * «Ordenar por» dice el orden que de verdad se ve: con ubicación, «Más cercanos»;
 * sin ella, «Más recientes», y entonces no se ofrece ordenar por cercanía.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";
import type { DiscoveryFilterValues, DiscoveryFiltersProps } from "./discovery-filters";

const CENTRO = { lat: 19.0437, lng: -98.1987, radius: 10000 };
const REALES = ["@radix-ui/react-dialog", "@vicino/shared", "@/lib/university", "@/lib/utils", "@/lib/geo/orden-por-cercania"];

async function filtros(sort: string | undefined, initialPosition: DiscoveryFiltersProps["initialPosition"]) {
  const pintor = pintorDeCliente();
  const { DiscoveryFilters } = await cargarReal<{ DiscoveryFilters: (props: DiscoveryFiltersProps) => unknown }>("components/shared/discovery-filters.tsx", {
    stubs: { react: { ...pintor.react, useId: () => "id" } },
    aislarEntrada: { reales: REALES },
  });
  const aplicados: DiscoveryFilterValues[] = [];
  const pantalla = pintor.montar(DiscoveryFilters, {
    value: { categories: [], tipo: "", priceMin: "", priceMax: "", sort },
    onApply: (valor) => { aplicados.push(valor); },
    showSort: true,
    showLocation: true,
    initialPosition,
  });
  const lista = () => {
    const [orden] = buscarElementos(pantalla.arbol(), "select").filter(({ props }) => buscarElementos(props?.children, "option").some(({ props: opcion }) => opcion?.value === "price_asc"));
    assert.ok(orden, "la lista «Ordenar por»");
    return orden;
  };
  return {
    opciones: () => buscarElementos(lista().props?.children, "option").map(textoDe),
    elegida: () => {
      const { value } = lista().props ?? {};
      return textoDe(buscarElementos(lista().props?.children, "option").find(({ props }) => props?.value === value));
    },
    elegir: (value: string) => (lista().props?.onChange as (evento: object) => void)({ target: { value } }),
    boton: () => pantalla.botones().find((nombre) => nombre.startsWith("Filtros")),
    tocar: pantalla.tocar,
    aplicados,
  };
}

const COMUNES = ["Más recientes", "Precio: menor a mayor", "Precio: mayor a menor", "Más vendidos"];

test("con ubicación, «Más cercanos» es la opción de entrada y no cuenta como filtro", async () => {
  const { opciones, elegida, boton } = await filtros(undefined, CENTRO);
  assert.deepEqual(opciones(), ["Más cercanos", ...COMUNES]);
  assert.equal(elegida(), "Más cercanos");
  assert.equal(boton(), "Filtros");
});

test("sin ubicación, la de entrada es «Más recientes» y no se ofrece la cercanía", async () => {
  for (const sort of [undefined, "nearest"]) {
    const { opciones, elegida, boton } = await filtros(sort, null);
    assert.deepEqual(opciones(), COMUNES);
    assert.equal(elegida(), "Más recientes");
    assert.equal(boton(), "Filtros");
  }
});

test("con ubicación, «Más recientes» es una elección: se aplica y cuenta como filtro", async () => {
  const { elegir, tocar, aplicados } = await filtros(undefined, CENTRO);
  elegir("newest");
  await tocar("Aplicar");
  assert.deepEqual(aplicados.map(({ sort }) => sort), ["newest"]);
  assert.equal((await filtros("newest", CENTRO)).boton(), "Filtros(1)");
});

test("volver a la opción de entrada, o tocar «Limpiar», quita el orden elegido", async () => {
  const { elegir, tocar, aplicados } = await filtros("price_asc", CENTRO);
  elegir("nearest");
  await tocar("Aplicar");
  const limpiado = await filtros("price_asc", CENTRO);
  await limpiado.tocar("Limpiar");
  assert.equal(limpiado.elegida(), "Más cercanos");
  await limpiado.tocar("Aplicar");
  assert.deepEqual([...aplicados, ...limpiado.aplicados].map(({ sort }) => sort), [undefined, undefined]);
});
