import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

async function montarDrawer(viewerUniversity: string | null = "BUAP") {
  const pintor = pintorDeCliente();
  const { FiltroCategoriasDrawer } = await cargarReal<{
    FiltroCategoriasDrawer: (props: object) => unknown;
  }>("components/shared/filtro-categorias-drawer.tsx", {
    stubs: {
      react: { ...pintor.react, useCallback: (f: unknown) => f, useId: () => "id" },
      "react-dom": { createPortal: (nodo: unknown) => nodo },
      "@/hooks/use-body-scroll-lock": { useBodyScrollLock: () => {} },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/categories/icons", "@/lib/university", "@/lib/utils"] },
  });
  const pantalla = pintor.montar(FiltroCategoriasDrawer, {
    seleccionadas: [],
    onAplicar: () => {},
    viewerUniversity,
  });
  await pantalla.tocar("Categorías");
  const buscador = () =>
    buscarElementos(pantalla.arbol(), "input").find((el) => el.props?.["aria-label"] === "Buscar categoría")!;
  const escribir = (valor: string) =>
    (buscador().props?.onChange as (e: object) => void)({ target: { value: valor } });
  const slugs = () =>
    buscarElementos(pantalla.arbol(), "button")
      .map((b) => b.props?.["data-categoria-slug"])
      .filter((s): s is string => typeof s === "string");
  return { pantalla, escribir, slugs, texto: () => textoDe(pantalla.arbol()) };
}

test("cajón de categorías filtra grupos por sinónimos/typos y oculta Universidad si no aplica", async () => {
  const prevDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = { body: {} };
  try {
    const { escribir, slugs, texto, pantalla } = await montarDrawer("BUAP");
    assert.ok(slugs().includes("universidad"));
    assert.ok(slugs().length > 60);

    escribir("pedas");
    assert.ok(slugs().includes("eventos"));
    assert.ok(!slugs().includes("universidad"));

    escribir("zzzz");
    assert.equal(slugs().length, 0);
    assert.match(texto(), /No encontramos esa categoría/);

    await pantalla.tocar("Limpiar búsqueda");
    assert.ok(slugs().includes("universidad"));
    assert.ok(slugs().length > 60);
  } finally {
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
  }
});
