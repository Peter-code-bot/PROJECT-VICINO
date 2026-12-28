/** Eliminar un cupón pregunta con la hoja de la app: dice cuál es y qué pasa, y se puede cancelar. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../../lib/pruebas/pintar-cliente";

interface Hoja {
  titulo: string;
  cuerpo: string;
  confirmar: string;
  peligroso?: boolean;
  onOpenChange: (abierta: boolean) => void;
  onConfirmar: () => void;
}

async function abrir() {
  const pintor = pintorDeCliente();
  const borrados: string[] = [];
  const avisos: string[] = [];
  const { CouponActions } = await cargarReal<{ CouponActions: (props: object) => unknown }>("app/seller/cupones/coupon-actions.tsx", {
    aislarEntrada: { reales: [] },
    stubs: {
      react: pintor.react,
      sonner: { toast: { success: (texto: string) => avisos.push(texto), error: (texto: string) => avisos.push(`mal: ${texto}`) } },
      "./actions": { toggleCoupon: () => assert.fail("no se tocó"), deleteCoupon: async (id: string) => { borrados.push(id); return { success: true }; } },
    },
    globales: { confirm: () => assert.fail("pregunta la app, no el navegador") },
  });
  const pantalla = pintor.montar(CouponActions, { id: "c1", codigo: "PAN10", activo: true });
  return { pantalla, borrados, avisos, hoja: () => buscarPorProp(pantalla.arbol(), "open", true)[0] as unknown as Hoja | undefined };
}

test("pregunta antes, y si dice que no, no se borra nada", async () => {
  const { pantalla, borrados, hoja } = await abrir();
  assert.equal(hoja(), undefined);
  await pantalla.tocar("Eliminar");
  assert.equal(hoja()?.titulo, "¿Eliminar el cupón PAN10?");
  assert.equal(hoja()?.cuerpo, "Ya nadie podrá usarlo. No se puede deshacer.");
  assert.deepEqual([hoja()?.confirmar, hoja()?.peligroso], ["Eliminar", true]);
  hoja()?.onOpenChange(false);
  assert.deepEqual([hoja(), borrados], [undefined, []]);
});

test("si dice que sí, se cierra la hoja y se borra ese cupón", async () => {
  const { pantalla, borrados, avisos, hoja } = await abrir();
  await pantalla.tocar("Eliminar");
  hoja()?.onConfirmar();
  assert.equal(hoja(), undefined);
  await new Promise((listo) => setImmediate(listo));
  assert.deepEqual([borrados, avisos], [["c1"], ["Cupón eliminado"]]);
});

test("en el teléfono, donde solo se ve su dibujo, los dos botones miden 44 px", async () => {
  const { pantalla } = await abrir();
  const clases = buscarElementos(pantalla.arbol(), "button").map((boton) => String(boton.props?.className));
  assert.equal(clases.length, 2);
  for (const clase of clases) assert.match(clase, /\bmin-h-11 min-w-11 justify-center\b/);
});
