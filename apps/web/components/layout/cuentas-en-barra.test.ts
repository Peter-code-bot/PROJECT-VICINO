/** «Cuentas» en la barra lateral de la computadora: cambiar de cuenta sin el menú del teléfono. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

const ANA = "00000000-0000-4000-8000-00000000000a";

interface Hoja {
  open: boolean;
  side: string;
  userId: string;
  onClose: () => void;
  onNavegar: () => void;
}

test("la barra la ofrece con sesión, justo después del perfil, y sin sesión no", async () => {
  const pintor = pintorDeCliente();
  const CuentasEnBarra = () => null;
  const Enlace = () => null;
  const { Sidebar } = await cargarReal<{ Sidebar: (props: object) => unknown }>("components/layout/sidebar.tsx", {
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/utils", "@/lib/navigation/tab-routes", "@/lib/publication-map-feature"] },
    stubs: {
      react: pintor.react,
      "next/navigation": { usePathname: () => "/", useRouter: () => ({}) },
      "@/components/auth/auth-link": { default: Enlace },
      "@/components/auth/muro-sesion": { useMuroSesion: () => ({ pedirSesion: () => true }) },
      "@/components/layout/chat-unread-provider": { useChatUnread: () => 0 },
      "@/components/layout/notification-unread-provider": { useNotificationUnread: () => ({ count: 0 }) },
      "@/components/layout/cuentas-en-barra": { CuentasEnBarra },
    },
  });
  const barra = (user: { id: string } | null) =>
    pintor.montar(Sidebar, { user, profile: { nombre: "Ana", foto: null, es_vendedor: false }, isAdmin: false }).arbol();

  assert.deepEqual(buscarElementos(barra({ id: ANA }), CuentasEnBarra).map(({ props }) => props?.userId), [ANA]);
  assert.deepEqual(buscarElementos(barra(null), CuentasEnBarra), []);

  // En el orden en que se leen: el perfil y luego sus cuentas.
  const enOrden: unknown[] = [];
  const recorrer = (nodo: unknown): void => {
    if (Array.isArray(nodo)) return nodo.forEach(recorrer);
    if (typeof nodo !== "object" || nodo === null || !("props" in nodo)) return;
    const { type, props } = nodo as { type: unknown; props: { href?: string; children?: unknown } };
    if (props.href === "/perfil") enOrden.push("perfil");
    if (type === CuentasEnBarra) enOrden.push("cuentas");
    recorrer(props.children);
  };
  recorrer(barra({ id: ANA }));
  assert.deepEqual(enOrden, ["perfil", "cuentas"]);
});

test("abre la hoja «Cuentas» a la derecha, y se cierra al cerrarla o al cambiar de cuenta", async () => {
  const pintor = pintorDeCliente();
  const HojaCuentas = () => null;
  const { CuentasEnBarra } = await cargarReal<{ CuentasEnBarra: (props: object) => unknown }>("components/layout/cuentas-en-barra.tsx", {
    stubs: {
      react: pintor.react,
      "react-dom": { createPortal: (nodo: unknown, sitio: unknown) => (assert.equal(sitio, "cuerpo"), nodo) },
      "@/components/cuentas/hoja-cuentas": { HojaCuentas },
    },
    globales: { document: { body: "cuerpo" } },
  });
  const pantalla = pintor.montar(CuentasEnBarra, { userId: ANA });
  const hoja = () => buscarElementos(pantalla.arbol(), HojaCuentas)[0]?.props as unknown as Hoja | undefined;
  const boton = () => buscarElementos(pantalla.arbol(), "button")[0]?.props;

  assert.equal(hoja(), undefined, "en el servidor no hay documento: la hoja se monta al tocar");
  assert.equal(boton()?.["aria-expanded"], false);
  for (const cerrar of ["onClose", "onNavegar"] as const) {
    await pantalla.tocar("Cuentas");
    assert.deepEqual([hoja()?.open, hoja()?.side, hoja()?.userId, boton()?.["aria-expanded"]], [true, "right", ANA, true]);
    hoja()?.[cerrar]();
    // Sigue montada para que se vea salir.
    assert.deepEqual([hoja()?.open, boton()?.["aria-expanded"]], [false, false], cerrar);
  }
});

test("la hoja sale por el lado que le piden, y en el teléfono sigue saliendo de abajo", async () => {
  for (const [side, esperado] of [["right", "right"], [undefined, "bottom"]] as const) {
    const pintor = pintorDeCliente();
    const BottomSheet = () => null;
    const { HojaCuentas } = await cargarReal<{ HojaCuentas: (props: object) => unknown }>("components/cuentas/hoja-cuentas.tsx", {
      aislarEntrada: { reales: ["@/lib/utils", "@/lib/cuentas/boveda", "@/lib/cuentas/agregando-cuenta"] },
      stubs: {
        react: { ...pintor.react, useCallback: (fn: unknown) => fn },
        "next/navigation": { useRouter: () => ({}) },
        "@/components/product/bottom-sheet": { BottomSheet },
        "@/hooks/use-no-leidos-cuentas": { useNoLeidosPorCuenta: () => ({ porCuenta: new Map() }) },
        "@/lib/cuentas/use-cuentas": { useCuentas: () => [] },
      },
    });
    const arbol = pintor.montar(HojaCuentas, { open: true, onClose() {}, onNavegar() {}, userId: ANA, side }).arbol();
    assert.equal(buscarElementos(arbol, BottomSheet)[0]?.props?.side, esperado);
  }
});

test("en el iPad, la hoja de la derecha deja libre la barra de estado", async () => {
  const pintor = pintorDeCliente();
  const { BottomSheet } = await cargarReal<{ BottomSheet: (props: object) => unknown }>("components/product/bottom-sheet.tsx", {
    stubs: { react: pintor.react, "@/hooks/use-body-scroll-lock": { useBodyScrollLock: () => undefined } },
  });
  const clases = (side: string) => String(buscarPorProp(pintor.montar(BottomSheet, { open: true, onClose() {}, side }).arbol(), "role", "dialog")[0]?.className);
  assert.match(clases("right"), /pt-\[env\(safe-area-inset-top\)\]/);
  assert.doesNotMatch(clases("bottom"), /safe-area-inset-top/);
});
