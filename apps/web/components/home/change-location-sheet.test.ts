import assert from "node:assert/strict";
import test from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarPorProp, cargarReal } from "../../lib/pruebas/cargar-real";
import { textoDe } from "../../lib/pruebas/pintar-cliente";

/**
 * La hoja abierta mientras otra pagina viene en camino: React deja en espera lo que va en startTransition hasta que
 * esa pagina llega. En Chrome lo recorre scripts/test-s12-filters-browser.ts, con un router que tarda.
 */
interface Guardada { lat: number; lng: number; radius: number }

const RECIENTE = { lat: 19.04, lng: -98.2, name: "Centro", fullName: "Centro, Puebla", timestamp: 1 };

async function abrirHoja({ conZona = true, recientes = [] as object[], sinCookies = false } = {}) {
  const guardadas: Guardada[] = [];
  const cookies = new Map([["vicino_location", "19.050,-98.200"], ["vicino_radius", "5000"]]);
  const locales = new Map([["vicino_last_location", "{}"], ["vicino_recent_locations", JSON.stringify(recientes)]]);
  const avisos: unknown[] = [];
  const documento = {
    body: {}, activeElement: null, addEventListener: () => {}, removeEventListener: () => {},
    get cookie() { return [...cookies].map(([clave, valor]) => `${clave}=${valor}`).join("; "); },
    set cookie(texto: string) { if (!sinCookies && texto.includes("max-age=0")) cookies.delete(texto.split("=")[0]!); },
  };
  let llegaElGps: (posicion: { coords: { latitude: number; longitude: number; accuracy: number } }) => void = () => {};
  let fallaElGps: (error: { code: number }) => void = () => {};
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
          state: conZona ? { status: "success", position: { lat: 19.05, lng: -98.2, radius: 5000 } } : { status: "idle" },
          setManualPosition: (posicion: Guardada) => { guardadas.push(posicion); return true; },
        }),
      },
      "@/hooks/use-body-scroll-lock": { useBodyScrollLock: () => {} },
      "@/lib/geo/cobertura": { useReglaCobertura: () => ({ modo: "pais" }) },
      "@/lib/geo/apple-geocoder": { reverseGeocodeWithApple: () => new Promise(() => {}) },
      "@/lib/haptics": { hapticSelection: async () => {} },
    },
    globales: {
      document: documento,
      window: { dispatchEvent: (evento: CustomEvent) => avisos.push([evento.type, evento.detail]) },
      localStorage: {
        getItem: (clave: string) => locales.get(clave) ?? null,
        setItem: (clave: string, valor: string) => { locales.set(clave, valor); },
        removeItem: (clave: string) => { locales.delete(clave); },
      },
      navigator: { geolocation: { getCurrentPosition: (llega: typeof llegaElGps, falla: typeof fallaElGps) => { llegaElGps = llega; fallaElGps = falla; } } },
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
    pintar, guardadas, cookies, locales, avisos,
    quitar: () => buscarPorProp(pintar(), "type", "button").find(({ children }) => textoDe(children).startsWith("Quitar mi ubicación")),
    listo: () => buscarPorProp(pintar(), "aria-label", "Listo")[0],
    cerrada: () => cerrada,
    fallaElGps: (code: number) => fallaElGps({ code }),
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

test("sin permiso de ubicación dice cómo activarlo y que la zona se puede elegir a mano", async () => {
  const hoja = await abrirHoja();
  const usarLaMia = buscarPorProp(hoja.pintar(), "type", "button").find(({ children }) => textoDe(children).includes("Usar mi ubicación actual"));
  (usarLaMia?.onClick as () => void)();
  hoja.fallaElGps(1);
  assert.match(textoDe(hoja.pintar()), /No tenemos permiso para usar tu ubicación\. Actívalo en los ajustes de tu teléfono o elige tu zona a mano\./);
});

test("«Quitar mi ubicación» borra la zona, sus dos cookies y las recientes, avisa a la pantalla y cierra", async () => {
  const hoja = await abrirHoja({ recientes: [RECIENTE] });
  (hoja.quitar()?.onClick as () => void)();
  assert.deepEqual([...hoja.cookies], []);
  assert.deepEqual([...hoja.locales], []);
  assert.deepEqual(hoja.avisos, [["vicino_location_updated", null]]);
  assert.equal(hoja.cerrada(), 1);
  assert.deepEqual(hoja.guardadas, []);
});

test("si el teléfono no deja quitarla, la hoja sigue abierta y lo dice", async () => {
  const hoja = await abrirHoja({ recientes: [RECIENTE], sinCookies: true });
  (hoja.quitar()?.onClick as () => void)();
  assert.equal(hoja.cerrada(), 0);
  assert.ok(hoja.locales.has("vicino_recent_locations"));
  // Fuera del botón: un lector de pantalla no lee los avisos que van dentro de uno.
  assert.deepEqual(buscarPorProp(hoja.pintar(), "role", "alert").map(({ children }) => textoDe(children)), ["No se pudo quitar tu ubicación. Intenta de nuevo."]);
  assert.deepEqual(buscarPorProp(hoja.quitar()?.children, "role", "status"), []);
  assert.equal(textoDe(hoja.quitar()?.children), "Quitar mi ubicaciónTambién borra tus ubicaciones recientes");
});

test("sin zona ni recientes no hay nada que quitar; con recientes, sí", async () => {
  assert.equal((await abrirHoja({ conZona: false })).quitar(), undefined);
  assert.ok((await abrirHoja({ conZona: false, recientes: [RECIENTE] })).quitar());
});

test("si el mapa no baja, en su lugar queda un aviso con «Reintentar» y la hoja sigue ahí", async () => {
  let bajarMapa: () => Promise<{ default: ComponentType }> = async () => { throw new Error("no se pidió"); };
  const reportes: unknown[] = [];
  await cargarReal("components/home/change-location-sheet.tsx", {
    stubs: {
      "next/dynamic": { default: (bajar: typeof bajarMapa) => { bajarMapa = bajar; return () => null; } },
      "./change-location-map": { get default(): never { throw new Error("ChunkLoadError"); } },
      "@/lib/observability/reportar": { reportarError: (...reporte: unknown[]) => { reportes.push(reporte); } },
    },
  });
  const { default: EnSuLugar } = await bajarMapa();
  assert.match(
    renderToStaticMarkup(createElement(EnSuLugar)),
    /^<div role="alert"[^>]*><p>No pudimos cargar el mapa\. Revisa tu conexión e intenta de nuevo, o busca tu zona arriba\.<\/p><button[^>]*>Reintentar<\/button><\/div>$/,
  );
  assert.equal(reportes.length, 1);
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
