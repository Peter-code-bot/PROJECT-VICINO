/**
 * Lo que el dialogo de eliminar promete sobre los eventos tiene que ser lo que
 * hace archivar_comunidad (20261222220000): los que faltan por terminar se
 * cancelan con aviso, y recuperar la comunidad no los devuelve.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

type Modulo = typeof import("./eliminar-comunidad");

test("antes de confirmar dice que los próximos eventos se cancelan, con aviso, y que no vuelven", async () => {
  const pintor = pintorDeCliente();
  const DialogDescription = () => null;
  const { EliminarComunidad } = await cargarReal<Modulo>("components/comunidades/admin/eliminar-comunidad.tsx", {
    aislarEntrada: { reales: [] },
    stubs: {
      react: pintor.react,
      "@/components/ui/dialog": {
        Dialog: () => null,
        DialogContent: () => null,
        DialogHeader: () => null,
        DialogTitle: () => null,
        DialogDescription,
      },
    },
  });
  const arbol = pintor
    .montar(EliminarComunidad as (props: unknown) => unknown, { communityId: "una", nombre: "Vecinos" })
    .arbol();
  const [descripcion] = buscarElementos(arbol, DialogDescription);
  const texto = textoDe(descripcion).replace(/\s+/g, " ");
  assert.match(texto, /Sus próximos eventos se cancelarán y avisaremos a quienes marcaron Asistiré\./);
  assert.match(texto, /los eventos cancelados no vuelven/);
});
