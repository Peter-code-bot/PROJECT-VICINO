/** «Volver a pedir» abre el formulario lleno y nada más: quien publica es la persona. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, espia } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../lib/pruebas/pintar-cliente";
import type { SolicitudPorRepetir } from "../../lib/solicitudes/volver-a-pedir";
import type { BorradorDeSolicitud } from "./create-request-drawer";

const VENCIDA: SolicitudPorRepetir = { id: "s1", title: "Busco plomero", description: null, budget_estimated: null, categories: [] };
const BORRADOR: BorradorDeSolicitud = { title: "Busco plomero", description: "", budget: "", expiryHours: 72, categories: [], imageFile: null, locationData: { lat: 0, lng: 0, address: "" } };
const BOTON = "Volver a pedir: Busco plomero";

interface Hoja { borrador: BorradorDeSolicitud; onClose(escrito: BorradorDeSolicitud | null): void; onCreated(): void }

async function abrir({ enLaLista = false, llenar = async () => BORRADOR }: { enLaLista?: boolean; llenar?: () => Promise<BorradorDeSolicitud> } = {}) {
  const sucesos: string[] = [];
  const pedidos = espia();
  const pintor = pintorDeCliente();
  const CreateRequestDrawer = () => null;
  const { VolverAPedir } = await cargarReal<typeof import("./volver-a-pedir")>("components/solicitudes/volver-a-pedir.tsx", {
    stubs: {
      react: pintor.react,
      "next/navigation": { useRouter: () => ({ push: (ruta: string) => { sucesos.push(`va a ${ruta}`); } }) },
      sonner: { toast: { success: (texto: string) => { sucesos.push(`bien: ${texto}`); }, error: (texto: string) => { sucesos.push(`mal: ${texto}`); } } },
      "@/hooks/use-request-return-scroll": { useOlvidarAltura: (lista: string) => () => { sucesos.push(`olvida la altura de ${lista}`); } },
      "@/lib/supabase/client": { createClient: () => "la base" },
      "@/lib/solicitudes/volver-a-pedir": { borradorDe: (...pedido: unknown[]) => { pedidos(...pedido); return llenar(); } },
      "./create-request-drawer": { CreateRequestDrawer },
    },
  });
  const pantalla = pintor.montar(VolverAPedir, { solicitud: VENCIDA, userId: "yo", alPublicar: enLaLista ? () => { sucesos.push("se vuelve a pedir la lista"); } : undefined });
  const boton = () => buscarElementos(pantalla.arbol(), "button")[0]!.props!;
  (boton().ref as { current: unknown }).current = { focus: () => { sucesos.push("el foco vuelve al botón"); } };
  return { ...pantalla, boton, sucesos, pedidos: pedidos.llamadas, hoja: () => buscarElementos(pantalla.arbol(), CreateRequestDrawer)[0]?.props as Hoja | undefined };
}

test("abre el formulario con lo que decía esa solicitud, y no publica nada", async () => {
  const { tocar, hoja, sucesos, pedidos } = await abrir();
  assert.equal(hoja(), undefined);
  await tocar(BOTON);
  assert.equal(hoja()?.borrador, BORRADOR);
  assert.deepEqual([sucesos, pedidos], [[], [["la base", VENCIDA]]]);
});

test("mientras abre lo dice, y otro toque no lo abre dos veces", async () => {
  let listo = (_: BorradorDeSolicitud) => {};
  const { boton, botones, tocar, hoja, pedidos } = await abrir({ llenar: () => new Promise((resolver) => { listo = resolver; }) });
  const abriendo = tocar(BOTON);
  assert.deepEqual([botones(), boton()["aria-busy"]], [["Abriendo…: Busco plomero"], true]);
  await tocar("Abriendo…: Busco plomero");
  listo(BORRADOR);
  await abriendo;
  assert.equal(pedidos.length, 1);
  assert.ok(hoja());
  assert.deepEqual(botones(), [BOTON]);
});

test("si no se pudo abrir, se avisa y se puede intentar otra vez", async () => {
  let falla = true;
  const { tocar, hoja, sucesos } = await abrir({ llenar: async () => { if (falla) throw new TypeError("Failed to fetch"); return BORRADOR; } });
  await tocar(BOTON);
  assert.deepEqual([sucesos, hoja()], [["mal: No se pudo abrir. Revisa tu conexión e inténtalo de nuevo."], undefined]);
  falla = false;
  await tocar(BOTON);
  assert.ok(hoja());
});

test("lo que se cambió sigue ahí si se cierra sin querer; el foco vuelve al botón", async () => {
  const { tocar, hoja, sucesos, pedidos } = await abrir();
  await tocar(BOTON);
  const cambiado = { ...BORRADOR, description: "Gotea el lavabo" };
  hoja()?.onClose(cambiado);
  assert.deepEqual([hoja(), sucesos], [undefined, ["el foco vuelve al botón"]]);
  await tocar(BOTON);
  assert.equal(hoja()?.borrador, cambiado);
  hoja()?.onClose(null);
  await tocar(BOTON);
  assert.equal(hoja()?.borrador, cambiado, "abrirla y cerrarla sin tocar nada no lo tira");
  assert.equal(pedidos.length, 1);
});

test("al publicarla desde su ficha se va a «Mis solicitudes», y se abre arriba, donde está la nueva", async () => {
  const { tocar, hoja, sucesos } = await abrir();
  await tocar(BOTON);
  hoja()?.onCreated();
  assert.equal(hoja(), undefined);
  assert.deepEqual(sucesos, ["bien: Tu solicitud ya está publicada.", "olvida la altura de mias:yo", "va a /?feed=solicitudes&tab=mias"]);
});

test("al publicarla desde la lista se queda ahí y la lista se pone al día", async () => {
  const { tocar, hoja, sucesos } = await abrir({ enLaLista: true });
  await tocar(BOTON);
  hoja()?.onClose({ ...BORRADOR, title: "Otra cosa" });
  await tocar(BOTON);
  hoja()?.onCreated();
  assert.deepEqual(sucesos.slice(-2), ["bien: Tu solicitud ya está publicada.", "se vuelve a pedir la lista"]);
  await tocar(BOTON);
  assert.equal(hoja()?.borrador, BORRADOR, "lo que ya se publicó no se queda escrito");
});
