import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";
import type { DiscoveryFiltersProps } from "./discovery-filters";

async function montarFiltros() {
  const pintor = pintorDeCliente();
  const { DiscoveryFilters } = await cargarReal<{ DiscoveryFilters: (props: DiscoveryFiltersProps) => unknown }>(
    "components/shared/discovery-filters.tsx",
    {
      stubs: { react: { ...pintor.react, useId: () => "id" } },
      aislarEntrada: { reales: ["@radix-ui/react-dialog", "@vicino/shared", "@/lib/university", "@/lib/utils", "@/lib/geo/orden-por-cercania"] },
    },
  );
  const pantalla = pintor.montar(DiscoveryFilters, {
    value: { categories: [], tipo: "", priceMin: "", priceMax: "" },
    onApply: () => {},
  });
  const buscador = () =>
    buscarElementos(pantalla.arbol(), "input").find((el) => el.props?.["aria-label"] === "Filtrar categorías")!;
  const escribir = (valor: string) =>
    (buscador().props?.onChange as (e: object) => void)({ target: { value: valor } });
  const slugs = () =>
    buscarElementos(pantalla.arbol(), "button")
      .map((b) => b.props?.["data-categoria-slug"])
      .filter((s): s is string => typeof s === "string");
  return { pantalla, buscador, escribir, slugs, texto: () => textoDe(pantalla.arbol()) };
}

test("DiscoveryFilters filtra categorías usando type='text' sin colisionar con el searchbox principal", async () => {
  const { pantalla, buscador, escribir, slugs, texto } = await montarFiltros();
  assert.equal(buscador().props?.type, "text");
  assert.equal(slugs().length, 60);

  escribir("ramos");
  assert.equal(slugs()[0], "flores");

  escribir("zzzz");
  assert.equal(slugs().length, 0);
  assert.match(texto(), /No encontramos esa categoría/);

  await pantalla.tocar("Limpiar búsqueda");
  assert.equal(slugs().length, 60);
});
