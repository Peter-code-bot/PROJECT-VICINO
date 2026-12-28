/**
 * Después de buscar, el campo se quedaba con el foco y sin sugerencias: tocarlo otra
 * vez o escribir no las traía, porque solo salían al recibir el foco.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../../lib/pruebas/pintar-cliente";

const Sugerencias = () => null;

async function campoEnfocado() {
  const pintor = pintorDeCliente();
  let sueltaElFoco = 0;
  const { SearchFilters } = await cargarReal<{ SearchFilters: (props: object) => unknown }>("app/(marketplace)/buscar/search-filters.tsx", {
    stubs: {
      react: { ...pintor.react, useCallback: (f: unknown) => f },
      "next/navigation": { useRouter: () => ({ push() {} }), useSearchParams: () => new URLSearchParams("q=cafe") },
      "@/hooks/use-search-history": { useSearchHistory: () => ({ history: [], addQuery() {}, removeQuery() {}, clearAll() {} }) },
      "@/components/search/search-autocomplete-dropdown": { SearchAutocompleteDropdown: Sugerencias },
    },
    aislarEntrada: { reales: ["@/lib/university"] },
  });
  const pantalla = pintor.montar(SearchFilters, { initialQuery: "cafe" });
  const props = (tipo: unknown) => buscarElementos(pantalla.arbol(), tipo)[0]?.props as Record<string, (dato?: unknown) => void> | undefined;
  (props("input")!.ref as unknown as { current: unknown }).current = { blur: () => { sueltaElFoco += 1; } };
  const marco = buscarElementos(pantalla.arbol(), "div").find((div) => div.props?.onFocus)!;
  (marco.props!.onFocus as () => void)();
  assert.ok(props(Sugerencias), "al entrar al campo, sugiere");
  return { props, veces: () => sueltaElFoco };
}

for (const [como, buscar] of [
  ["con «Buscar» del teclado", (props) => props("form")!.onSubmit!({ preventDefault() {} })],
  ["tocando una sugerencia", (props) => props(Sugerencias)!.onSelect!("café de olla")],
] as Array<[string, (props: Awaited<ReturnType<typeof campoEnfocado>>["props"]) => void]>) {
  test(`${como}, el campo suelta el teclado y cierra las sugerencias`, async () => {
    const { props, veces } = await campoEnfocado();
    buscar(props);
    assert.equal(veces(), 1);
    assert.equal(props(Sugerencias), undefined);
  });
}

test("después de buscar, tocar el campo o escribir vuelve a sugerir", async () => {
  for (const volver of [
    (input: Record<string, (dato?: unknown) => void>) => input.onClick!(),
    (input: Record<string, (dato?: unknown) => void>) => input.onChange!({ target: { value: "cafe de" } }),
  ]) {
    const { props } = await campoEnfocado();
    props("form")!.onSubmit!({ preventDefault() {} });
    volver(props("input")!);
    assert.ok(props(Sugerencias));
  }
});
