import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

async function montarCategoria(initialValue: string | null = null) {
  const pintor = pintorDeCliente();
  const cambios: Array<string | null> = [];
  const { Categoria } = await cargarReal<{
    Categoria: (props: { value: string | null; onChange: (value: string | null) => void }) => unknown;
  }>("components/onboarding/seller-steps.tsx", {
    stubs: {
      react: pintor.react,
      "next/image": { default: () => null },
      "@/components/profile/metodos-pago-selector": { MetodosPagoSelector: () => null },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/categories/icons"] },
  });
  const pantalla = pintor.montar(Categoria, {
    value: initialValue,
    onChange: (slug) => cambios.push(slug),
  });
  const buscador = () =>
    buscarElementos(pantalla.arbol(), "input").find((el) => el.props?.type === "search")!;
  const escribir = (valor: string) =>
    (buscador().props?.onChange as (e: object) => void)({ target: { value: valor } });
  const radios = () =>
    buscarElementos(pantalla.arbol(), "input").filter((el) => el.props?.type === "radio");
  return { pantalla, cambios, escribir, radios, texto: () => textoDe(pantalla.arbol()) };
}

test("alta de vendedor muestra las 60 categorías sin filtro y filtra con modismos y errores", async () => {
  const { escribir, radios, texto } = await montarCategoria("ropa");
  assert.equal(radios().length, 60);

  escribir("flroes");
  assert.ok(radios().some((r) => r.props?.value === "flores"));
  assert.ok(!radios().some((r) => r.props?.value === "ropa"));
  assert.match(texto(), /Categoría elegida:.*Ropa y Accesorios/);

  escribir("pedas");
  assert.equal(radios()[0]?.props?.value, "eventos");
});

test("sin coincidencias ofrece limpiar búsqueda y elegir Otros Productos / Otros Servicios", async () => {
  const { pantalla, cambios, escribir, radios, texto } = await montarCategoria(null);
  escribir("zzzz");
  assert.equal(radios().length, 0);
  assert.match(texto(), /No encontramos esa categoría/);

  await pantalla.tocar("Otros Servicios");
  assert.deepEqual(cambios, ["otros-servicios"]);

  await pantalla.tocar("Limpiar búsqueda");
  assert.equal(radios().length, 60);
});

test("Enter en el buscador evita enviar el formulario y suelta el foco", async () => {
  const { pantalla } = await montarCategoria(null);
  const buscador = buscarElementos(pantalla.arbol(), "input").find((el) => el.props?.type === "search")!;
  let prevenido = false;
  let desenfocado = false;
  (buscador.props?.onKeyDown as (e: object) => void)({
    key: "Enter",
    preventDefault: () => { prevenido = true; },
    currentTarget: { blur: () => { desenfocado = true; } },
  });
  assert.equal(prevenido, true);
  assert.equal(desenfocado, true);
});
