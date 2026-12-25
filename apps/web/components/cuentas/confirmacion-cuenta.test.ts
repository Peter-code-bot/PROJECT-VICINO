/** La pregunta antes de lo que no se deshace. */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";

test("si no cabe en la pantalla se desplaza: con la letra al doble, en un teléfono, «Cancelar» quedaría fuera", async () => {
  const [DialogContent, vacio] = [() => null, () => null];
  const { ConfirmacionCuenta } = await cargarReal<typeof import("./confirmacion-cuenta")>("components/cuentas/confirmacion-cuenta.tsx", {
    stubs: {
      react: { useRef: (current: unknown) => ({ current }) },
      "@/components/ui/dialog": { Dialog: vacio, DialogContent, DialogDescription: vacio, DialogFooter: vacio, DialogHeader: vacio, DialogTitle: vacio },
      "@/components/ui/button": { Button: vacio },
      "@/components/ui/boton-de-confirmar": { BotonDeConfirmar: vacio },
    },
  });
  const pregunta = ConfirmacionCuenta({
    open: true, titulo: "¿Borrar?", descripcion: "No se puede recuperar.", confirmar: "Borrar", pendiente: false,
    onClose: () => {}, onConfirmar: () => {}, restaurarFoco: () => {},
  });
  const [caja] = buscarElementos(pregunta, DialogContent);
  assert.match(String(caja?.props?.className), /(^| )max-h-\[calc\(100dvh-[^ ]+ .*\boverflow-y-auto\b/);
});
