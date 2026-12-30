/**
 * «Editar cuadrícula» abre el perfil desde arriba: las tarjetas que se arrastran quedaban detrás de la barra de abajo y
 * el dedo le pegaba a la barra. Se llega con el aviso y sus tarjetas a la vista.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../../lib/pruebas/pintar-cliente";

type Modulo = typeof import("./profile-tabs");

/** Los movimientos de la página al entrar al perfil con esa dirección. */
async function alEntrar(direccion: string, isVendedor = true): Promise<unknown[]> {
  const pintor = pintorDeCliente();
  let efectos: Array<() => void> = [];
  const movimientos: unknown[] = [];
  const { ProfileProducts } = await cargarReal<Modulo>("app/(marketplace)/perfil/profile-tabs.tsx", {
    stubs: {
      react: { ...pintor.react, useEffect: (efecto: () => void) => { efectos = [...efectos, efecto]; } },
      "next/navigation": { useRouter: () => ({}), usePathname: () => "/perfil", useSearchParams: () => new URLSearchParams(direccion) },
      "./actions": {},
      "@dnd-kit/core": { useSensors: () => [], useSensor: () => null, DndContext: () => null },
    },
    aislarEntrada: { reales: [] },
  });
  const arbol = pintor.montar(ProfileProducts, { products: [], isVendedor }).arbol();
  const aviso = buscarElementos(arbol, "div").find(({ props }) => String(props?.className).includes("scroll-mt-"));
  if (aviso) (aviso.props?.ref as { current: object }).current = { scrollIntoView: (opciones: unknown) => movimientos.push(opciones) };
  for (const efecto of efectos) efecto();
  return movimientos;
}

test("al entrar a acomodar, la página baja hasta el aviso; en el perfil de siempre no se mueve", async () => {
  assert.deepEqual(await alEntrar("edit=products"), [{ block: "start" }]);
  assert.deepEqual(await alEntrar(""), []);
  assert.deepEqual(await alEntrar("edit=products", false), [], "quien no vende no tiene nada que acomodar");
});
