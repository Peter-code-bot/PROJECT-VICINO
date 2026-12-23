/**
 * Acomodar la cuadrícula y tocar «Guardar» sin red. La llamada lanzaba, «Guardar»
 * y «Cancelar» se quedaban apagados y no había aviso ni salida.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarPorProp, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../../lib/pruebas/pintar-cliente";

type Orden = Array<{ id: string; sort_order: number }>;

async function montar(guardar: (orden: Orden) => Promise<{ error?: string }>) {
  const pintor = pintorDeCliente();
  const avisos: string[] = [];
  const destinos: string[] = [];
  const closestCenter = () => null;
  const { ProfileProducts } = await cargarReal<{ ProfileProducts: (props: object) => unknown }>("app/(marketplace)/perfil/profile-tabs.tsx", {
    stubs: {
      react: pintor.react,
      sonner: { toast: { error: (texto: string) => avisos.push(texto) } },
      "@/lib/avisar-error": { avisarError: (texto: string) => avisos.push(texto) },
      "next/navigation": {
        useRouter: () => ({ push: (destino: string) => destinos.push(destino) }),
        usePathname: () => "/perfil",
        useSearchParams: () => new URLSearchParams("edit=products"),
      },
      "@dnd-kit/core": { DndContext: () => null, closestCenter, MouseSensor: null, TouchSensor: null, useSensor: () => null, useSensors: () => [] },
      "./actions": { updateProductsOrder: guardar },
    },
    aislarEntrada: { reales: ["@dnd-kit/sortable", "@dnd-kit/utilities", "@vicino/shared", "@/lib/auth/con-tope", "@/lib/utils", "@/lib/sin-lanzar", "@/lib/accion-de-otra-version", "@/lib/next-navigation-error"] },
  });
  const products = ["pan", "miel"].map((id) => ({ id, titulo: id, precio: 50, categoria: "comida", slug: id, estatus: "disponible" }));
  const pintado = pintor.montar(ProfileProducts, { products, isVendedor: true });
  return {
    avisos, destinos,
    tocar: (nombre: string) => pintado.tocar(nombre),
    /** Arrastra la miel al lugar del pan. */
    acomodar: () => {
      const [cuadricula] = buscarPorProp(pintado.arbol(), "collisionDetection", closestCenter);
      (cuadricula?.onDragEnd as (evento: object) => void)({ active: { id: "miel" }, over: { id: "pan" } });
    },
  };
}

const SIN_CONFIRMAR = "No pudimos confirmar si se guardó el orden. Revisa tu conexión y vuelve a tocar «Guardar».";
const ACOMODADO: Orden = [{ id: "miel", sort_order: 0 }, { id: "pan", sort_order: 1 }];

test("si se corta la red al guardar el orden, avisa y se puede reintentar con el mismo acomodo", async () => {
  const recibidos: Orden[] = [];
  const perfil = await montar(async (orden) => {
    recibidos.push(orden);
    if (recibidos.length === 1) throw new TypeError("Failed to fetch");
    return {};
  });
  perfil.acomodar();
  await perfil.tocar("Guardar");
  assert.deepEqual([perfil.avisos, perfil.destinos], [[SIN_CONFIRMAR], []]);
  // tocar() falla si el botón sigue apagado.
  await perfil.tocar("Guardar");
  assert.deepEqual(recibidos, [ACOMODADO, ACOMODADO]);
  assert.deepEqual([perfil.avisos.length, perfil.destinos], [1, ["/perfil"]]);
});

test("con una versión anterior no pide repetir: pide actualizar", async () => {
  const perfil = await montar(async () => { throw Object.assign(new Error("Server Action was not found on the server."), { name: "UnrecognizedActionError" }); });
  await perfil.tocar("Guardar");
  assert.match(perfil.avisos[0] ?? "", /VICINO se actualizó/);
});

test("si guardar el orden no contesta, deja de esperar", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const perfil = await montar(() => new Promise(() => {}));
  const guardando = perfil.tocar("Guardar");
  t.mock.timers.tick(20_000);
  await guardando;
  assert.deepEqual(perfil.avisos, [SIN_CONFIRMAR]);
  await perfil.tocar("Cancelar");
  assert.deepEqual(perfil.destinos, ["/perfil"]);
});
