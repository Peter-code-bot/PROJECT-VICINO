import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

async function montarDropdown(query: string, suggestions: string[] = [], fallo = false) {
  const pintor = pintorDeCliente();
  const elegidasCategoria: Array<[string, string]> = [];
  const busquedasProducto: string[] = [];
  const { SearchAutocompleteDropdown } = await cargarReal<{
    SearchAutocompleteDropdown: (props: object) => unknown;
  }>("components/search/search-autocomplete-dropdown.tsx", {
    stubs: {
      react: pintor.react,
      "@/hooks/use-search-suggestions": {
        useSearchSuggestions: () => ({ suggestions, loading: false, fallo }),
      },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/categories/icons"] },
  });

  const pantalla = pintor.montar(SearchAutocompleteDropdown, {
    query,
    history: [],
    onSelect: () => {},
    onSelectCategory: (slug: string, name: string) => elegidasCategoria.push([slug, name]),
    onRemoveHistory: () => {},
    onClearHistory: () => {},
    onSearchUsers: () => {},
    onSearchProducts: (q: string) => busquedasProducto.push(q),
  });

  return { pantalla, elegidasCategoria, busquedasProducto, texto: () => textoDe(pantalla.arbol()) };
}

for (const [escrito, slug, nombre] of [
  ["florería", "flores", "Flores"],
  ["ramos", "flores", "Flores"],
  ["antro", "eventos", "Eventos"],
  ["pedas", "eventos", "Eventos"],
  ["zaptos", "calzado", "Calzado"],
] as const) {
  test(`autocompletado sugiere ${nombre} para «${escrito}» y permite elegirla`, async () => {
    const { pantalla, elegidasCategoria, busquedasProducto, texto } = await montarDropdown(escrito, []);
    assert.match(texto(), /Categorías relacionadas/);
    assert.match(texto(), new RegExp(nombre));
    assert.match(texto(), new RegExp(`Buscar «${escrito}» en publicaciones`));
    const botonCategoria = buscarElementos(pantalla.arbol(), "button").find((b) =>
      textoDe(b).includes(nombre) && textoDe(b).includes("Ver categoría"),
    );
    assert.ok(botonCategoria, "debe renderizar el botón de categoría");
    (botonCategoria.props?.onClick as () => void)();
    assert.deepEqual(elegidasCategoria, [[slug, nombre]]);

    const botonBuscar = buscarElementos(pantalla.arbol(), "button").find((b) =>
      textoDe(b).includes(`Buscar «${escrito}» en publicaciones`),
    );
    assert.ok(botonBuscar, "debe ofrecer buscar en publicaciones cuando no hay sugerencias exactas");
    (botonBuscar.props?.onClick as () => void)();
    assert.deepEqual(busquedasProducto, [escrito]);
  });
}

test("si las sugerencias no llegaron no dice que no haya: ofrece buscar lo escrito", async () => {
  const { texto } = await montarDropdown("zzzz", [], true);
  assert.doesNotMatch(texto(), /Sin sugerencias/);
  assert.match(texto(), /Buscar «zzzz» en publicaciones/);
});

test("sin coincidencias de categoría ni sugerencias muestra el estado vacío", async () => {
  const { texto } = await montarDropdown("zzzz", []);
  assert.doesNotMatch(texto(), /Categorías relacionadas/);
  assert.match(texto(), /Sin sugerencias exactas/);
});
