/**
 * En la computadora, la ficha no tenía cómo compartirse: «Compartir» solo salía en las
 * opciones de la foto, que son del teléfono.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

const ENLACE = "https://vicino.test/ropa/playera";

async function tocar(navigator: object) {
  const avisos: string[] = [];
  const pintor = pintorDeCliente();
  const { CompartirPublicacion } = await cargarReal<{ CompartirPublicacion: (props: { titulo: string }) => unknown }>("components/product/compartir-publicacion.tsx", {
    stubs: { sonner: { toast: { success: (texto: string) => avisos.push(`bien: ${texto}`), error: (texto: string) => avisos.push(`mal: ${texto}`) } } },
    globales: { window: { location: new URL(`${ENLACE}?from=publication`) }, navigator },
  });
  await pintor.montar(CompartirPublicacion, { titulo: "Playera" }).tocar("Compartir");
  await new Promise((listo) => setTimeout(listo, 0));
  return avisos;
}

test("sin hoja para compartir, copia el enlace limpio y lo dice", async () => {
  const copiado: string[] = [];
  assert.deepEqual(await tocar({ clipboard: { writeText: async (texto: string) => { copiado.push(texto); } } }), ["bien: Enlace copiado"]);
  assert.deepEqual(copiado, [ENLACE]);
});

test("si no se puede copiar, lo dice; con hoja del sistema, no avisa nada", async () => {
  assert.deepEqual(await tocar({}), ["mal: No se pudo copiar el enlace"]);
  const compartido: object[] = [];
  assert.deepEqual(await tocar({ share: async (datos: object) => { compartido.push(datos); } }), []);
  assert.deepEqual(compartido, [{ title: "Playera", url: ENLACE }]);
});

test("la ficha de computadora lo ofrece a cualquiera, menos si está en revisión", async () => {
  const Compartir = () => null;
  const { ProductDetailDesktop } = await cargarReal<{ ProductDetailDesktop: (props: object) => unknown }>("components/product/product-detail-desktop.tsx", {
    stubs: {
      "next/navigation": { usePathname: () => "/ropa/playera", useRouter: () => ({}), useSearchParams: () => new URLSearchParams() },
      "@/lib/chat/entrada-chat": { enlaceAlChat: () => ({}), textoDeCompra: () => "" },
      "./compartir-publicacion": { CompartirPublicacion: Compartir },
    },
    aislarEntrada: { reales: [] },
  });
  const botones = (props: object) => buscarElementos(ProductDetailDesktop({
    product: { id: "p1", titulo: "Playera", creador_id: "v1", estatus: "disponible" }, seller: { id: "v1" }, user: null, ...props,
  }), Compartir).map((boton) => boton.props?.titulo);
  assert.deepEqual(botones({}), ["Playera"], "sin cuenta");
  assert.deepEqual(botones({ user: { id: "u1" }, sePuedeCompartir: true }), ["Playera"]);
  assert.deepEqual(botones({ user: { id: "v1" }, isOwner: true, sePuedeCompartir: false }), []);
});
