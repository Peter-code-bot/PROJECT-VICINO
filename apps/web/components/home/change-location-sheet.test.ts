import assert from "node:assert/strict";
import test from "node:test";
import { buscarPorProp, cargarReal } from "../../lib/pruebas/cargar-real";

/**
 * La hoja abierta mientras otra pagina viene en camino: React deja en espera lo que va en startTransition hasta que
 * esa pagina llega. En Chrome lo recorre scripts/test-s12-filters-browser.ts, con un router que tarda.
 */
interface Guardada { lat: number; lng: number; radius: number }

async function abrirHoja() {
  const guardadas: Guardada[] = [];
  let llegaElGps: (posicion: { coords: { latitude: number; longitude: number; accuracy: number } }) => void = () => {};
  const memoria: unknown[] = [];
  let turno = 0;
  let efectos: Array<() => unknown> = [];
  const recordar = (crear: () => unknown) => {
    const n = turno++;
    if (!(n in memoria)) memoria[n] = crear();
    return n;
  };
  const valorDe = (v: unknown, previo?: unknown) => (typeof v === "function" ? (v as (p: unknown) => unknown)(previo) : v);
  const { ChangeLocationSheet } = await cargarReal<{ ChangeLocationSheet: (p: object) => unknown }>("components/home/change-location-sheet.tsx", {
    stubs: {
      react: {
        useState: (inicial: unknown) => {
          const n = recordar(() => valorDe(inicial));
          return [memoria[n], (v: unknown) => { memoria[n] = valorDe(v, memoria[n]); }];
        },
        useRef: (inicial: unknown) => memoria[recordar(() => ({ current: inicial }))],
        useMemo: (crear: () => unknown) => crear(),
        useCallback: (fn: unknown) => fn,
        useEffect: (efecto: () => unknown) => void efectos.push(efecto),
        startTransition: () => {},
      },
      "react-dom": { createPortal: (nodo: unknown) => nodo },
      "framer-motion": { AnimatePresence: "div", motion: { div: "div" }, useReducedMotion: () => true },
      "@/hooks/useGeolocation": {
        useGeolocation: () => ({
          state: { status: "success", position: { lat: 19.05, lng: -98.2, radius: 5000 } },
          setManualPosition: (posicion: Guardada) => { guardadas.push(posicion); return true; },
        }),
      },
      "@/hooks/use-body-scroll-lock": { useBodyScrollLock: () => {} },
      "@/lib/geo/cobertura": { useReglaCobertura: () => ({ modo: "pais" }) },
      "@/lib/geo/apple-geocoder": { reverseGeocodeWithApple: () => new Promise(() => {}) },
      "@/lib/haptics": { hapticSelection: async () => {} },
    },
    globales: {
      document: { body: {}, activeElement: null, addEventListener: () => {}, removeEventListener: () => {} },
      localStorage: { getItem: () => null, setItem: () => {} },
      navigator: { geolocation: { getCurrentPosition: (llega: typeof llegaElGps) => { llegaElGps = llega; } } },
    },
  });
  let cerrada = 0;
  const pintar = () => {
    turno = 0;
    efectos = [];
    return ChangeLocationSheet({ open: true, onClose: () => { cerrada += 1; } });
  };
  pintar();
  // Al aparecer corren todos los efectos; los que piden datos a la red no hacen falta aqui.
  for (const efecto of efectos) {
    try { efecto(); } catch { /* sin navegador */ }
  }
  return {
    pintar, guardadas,
    listo: () => buscarPorProp(pintar(), "aria-label", "Listo")[0],
    cerrada: () => cerrada,
    llegaElGps: (latitude: number, longitude: number) => llegaElGps({ coords: { latitude, longitude, accuracy: 50 } }),
  };
}

test("«Listo» se puede tocar aunque otra pagina venga en camino", async () => {
  const hoja = await abrirHoja();
  const listo = hoja.listo();
  assert.equal(listo?.disabled, false);
  (listo?.onClick as () => void)();
  assert.equal(hoja.cerrada(), 1);
});

for (const [accion, tocar] of [
  ["cambiar el radio", (dibujo: unknown) => (buscarPorProp(dibujo, "value", 5000)[0]?.onChange as (e: object) => void)({ target: { value: "25000" } })],
  ["tocar «Listo»", (dibujo: unknown) => (buscarPorProp(dibujo, "aria-label", "Listo")[0]?.onClick as () => void)()],
] as const) {
  test(`${accion} justo al llegar el GPS conserva el punto nuevo`, async () => {
    const hoja = await abrirHoja();
    // Lo que hay en pantalla cuando llega el GPS: React todavia no vuelve a dibujar.
    const dibujo = hoja.pintar();
    const usar = buscarPorProp(dibujo, "type", "button").map(({ onClick }) => onClick as () => void).find((fn) => String(fn).includes("getCurrentPosition"));
    assert.ok(usar, "no encuentra «Usar mi ubicación actual»");
    usar();
    hoja.llegaElGps(19.07238, -98.22414);
    tocar(dibujo);
    const ultima = hoja.guardadas.at(-1);
    assert.deepEqual([ultima?.lat, ultima?.lng], [19.07238, -98.22414]);
  });
}
