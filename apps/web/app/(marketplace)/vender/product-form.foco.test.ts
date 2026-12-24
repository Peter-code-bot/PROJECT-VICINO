/** Los tres botones de tipo enseñan el foco del teclado: el radio va oculto y el aro lo pinta su caja. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../../lib/pruebas/pintar-cliente";

test("«Producto físico», «Servicio local» y «Renta o inmueble» llevan el mismo aro de foco", async () => {
  const pintor = pintorDeCliente();
  const { ProductForm } = await cargarReal<{ ProductForm: (props: object) => unknown }>("app/(marketplace)/vender/product-form.tsx", {
    stubs: {
      react: { ...pintor.react, useId: () => "id", useSyncExternalStore: (_suscribir: unknown, leer: () => unknown) => leer() },
      "next/dynamic": { default: () => () => null },
      "./actions": {},
    },
    aislarEntrada: {
      reales: ["./renta-o-inmueble", "./use-respaldo", "@/lib/publicaciones/respaldo-de-publicar", "@vicino/shared", "@/lib/geo/ubicacion-publica", "@/lib/geo/escritura-ubicacion", "@/lib/media/product-media-policy", "@/lib/utils"],
    },
  });
  const pantalla = pintor.montar(ProductForm, { userId: "v1", mode: "create", decimalesAproximada: 2 });
  const tipos = buscarElementos(pantalla.arbol(), "label").filter((label) =>
    buscarElementos(label, "input").some(({ props }) => props?.name === "tipo"));
  assert.equal(tipos.length, 3);
  for (const tipo of tipos) {
    assert.match(String(buscarElementos(tipo, "div")[0]?.props?.className), /peer-focus-visible:ring-2 peer-focus-visible:ring-primary/);
  }
});
