/**
 * Unas clases o un cuarto en renta no son un producto: el botón de su ficha dice «Me interesa».
 * El enlace es el mismo de siempre, porque el aviso a quien vende no cambia.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { textoDe } from "../../lib/pruebas/pintar-cliente";

const VENDE = "11111111-1111-4111-8111-111111111111";
const FICHA = "33333333-3333-4333-8333-333333333333";
const CLAVE = "44444444-4444-4444-8444-444444444444";
const COMPRAR = `/chat?seller=${VENDE}&product=${FICHA}&intent=buy&k=${CLAVE}`;
const Link = () => null;

async function enlaces(archivo: string, componente: string, props: object) {
  const modulo = await cargarReal<Record<string, (props: object) => unknown>>(archivo, {
    aislarEntrada: { reales: ["@/lib/chat/entrada-chat", "@/lib/utils", "@vicino/shared"] },
    stubs: {
      react: { useState: (inicial: unknown) => [inicial, () => {}], useEffect: () => {}, useRef: (inicial: unknown) => ({ current: inicial }) },
      "@/components/auth/auth-link": { default: Link },
      "next/navigation": { usePathname: () => "/ficha", useSearchParams: () => new URLSearchParams(), useRouter: () => ({}) },
    },
  });
  return buscarElementos(modulo[componente]!(props), Link).map(({ props }) => ({ texto: textoDe(props?.children).trim(), href: props?.href }));
}

const ficha = (tipo: string | null, quien: { sesion?: boolean; dueno?: boolean }) => ({
  purchaseIntentKey: CLAVE, productId: FICHA, sellerId: VENDE, isOwner: !!quien.dueno, hasSession: !!quien.sesion, estatus: "disponible", tipo,
  product: { id: FICHA, estatus: "disponible", tipo }, seller: { id: VENDE }, user: quien.sesion ? { id: "u1" } : null,
});

for (const [archivo, componente] of [
  ["components/product/sticky-cta.tsx", "StickyCta"],
  ["components/product/product-detail-desktop.tsx", "ProductDetailDesktop"],
] as const) {
  for (const [tipo, texto] of [["producto", "Quiero comprarlo"], ["servicio", "Me interesa"], [null, "Quiero comprarlo"]] as const) {
    test(`${componente}: en ${tipo ?? "una sin tipo"} dice «${texto}», con y sin sesión`, async () => {
      const conSesion = await enlaces(archivo, componente, ficha(tipo, { sesion: true }));
      assert.deepEqual(conSesion.filter(({ href }) => href === COMPRAR).map((enlace) => enlace.texto), [texto]);
      const sinSesion = await enlaces(archivo, componente, ficha(tipo, {}));
      assert.deepEqual(sinSesion, [{ texto, href: "/login?next=%2Fficha" }]);
    });
  }

  test(`${componente}: quien publicó edita su publicación`, async () => {
    const suyos = await enlaces(archivo, componente, ficha("servicio", { sesion: true, dueno: true }));
    assert.equal(suyos.find(({ href }) => href === `/vender/${FICHA}/editar`)?.texto, "Editar publicación");
  });
}
