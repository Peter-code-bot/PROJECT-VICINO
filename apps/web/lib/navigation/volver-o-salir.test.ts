/**
 * «Volver» siempre saca de la pantalla. Con un enlace abierto en una pestaña nueva, detrás
 * solo quedaba el camino de entrar y tocarlo no movía nada.
 */
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { cargarReal } from "../pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../pruebas/pintar-cliente";

afterEach(() => mock.timers.reset());

const FICHA = "/hogar/silla";

/** Una pestaña con esas entradas; `detras`: la de atrás es otra pantalla. */
async function pestana({ largo = 2, detras = false, ruta = FICHA, sinMemoria = false } = {}) {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
  const pasos: string[] = [];
  const oyentes = new Map<string, () => void>();
  const guardado = new Map<string, string>();
  const window = {
    location: new URL(ruta, "https://vicino.test"),
    history: { length: largo },
    addEventListener: (evento: string, oir: () => void) => void oyentes.set(evento, oir),
    removeEventListener: (evento: string) => void oyentes.delete(evento),
  };
  const sessionStorage = {
    getItem: (clave: string) => { if (sinMemoria) throw new Error("bloqueada"); return guardado.get(clave) ?? null; },
    setItem: (clave: string, valor: string) => { if (sinMemoria) throw new Error("bloqueada"); guardado.set(clave, valor); },
    removeItem: (clave: string) => void guardado.delete(clave),
  };
  // Los dos comparten lo guardado: uno lo anota al entrar y el otro lo lee después.
  const globales = { window, sessionStorage, location: window.location };
  const { anotarLlegada } = await cargarReal<typeof import("../auth/llegada")>("lib/auth/llegada.ts", { globales });
  const router = {
    back: () => { pasos.push("atrás"); if (detras) oyentes.get("popstate")?.(); },
    push: (a: string) => void pasos.push(a),
  };
  /** Abre la pantalla y devuelve su «Volver». */
  const abrir = async () => {
    const pintor = pintorDeCliente();
    const { react, correr } = conEfectos(pintor.react);
    const { useVolverOSalir } = await cargarReal<typeof import("./volver-o-salir")>("lib/navigation/volver-o-salir.ts", {
      globales, stubs: { react, "next/navigation": { useRouter: () => router } },
    });
    const pantalla = pintor.montar(() => useVolverOSalir(), undefined);
    pantalla.arbol();
    correr();
    return () => (pantalla.arbol() as () => void)();
  };
  return { pasos, oyentes, anotarLlegada, abrir };
}

test("regresa a la pantalla de antes, y ahí se queda", async () => {
  const { pasos, oyentes, abrir } = await pestana({ detras: true });
  (await abrir())();
  mock.timers.tick(5_000);
  assert.deepEqual(pasos, ["atrás"]);
  assert.equal(oyentes.size, 0);
});

test("sin nada detrás sale al inicio", async () => {
  const { pasos, abrir } = await pestana({ largo: 1 });
  (await abrir())();
  assert.deepEqual(pasos, ["/"]);
});

test("si «atrás» no mueve nada, sale al inicio; tocar otra vez mientras tanto no regresa doble", async () => {
  const { pasos, abrir } = await pestana();
  const volver = await abrir();
  volver();
  volver();
  mock.timers.tick(800);
  assert.deepEqual(pasos, ["atrás", "/"]);
});

test("si detrás hay una página que se vuelve a pedir, la espera aunque tarde", async () => {
  const { pasos, oyentes, abrir } = await pestana();
  (await abrir())();
  oyentes.get("beforeunload")?.();
  mock.timers.tick(5_000);
  assert.deepEqual([pasos, oyentes.size], [["atrás"], 0]);
});

test("en la primera pantalla después de entrar sale al inicio; si la abre otra vez, regresa como siempre", async () => {
  const { pasos, anotarLlegada, abrir } = await pestana({ detras: true });
  anotarLlegada(`${FICHA}?de=whatsapp`);
  (await abrir())();
  (await abrir())();
  assert.deepEqual(pasos, ["/", "atrás"]);
});

test("en otra pantalla, media hora después o sin memoria, regresa como siempre", async () => {
  const otra = await pestana({ detras: true });
  otra.anotarLlegada("/hogar/mesa");
  (await otra.abrir())();
  const tarde = await pestana({ detras: true });
  tarde.anotarLlegada(FICHA);
  mock.timers.tick(31 * 60_000);
  (await tarde.abrir())();
  const bloqueada = await pestana({ detras: true, sinMemoria: true });
  bloqueada.anotarLlegada(FICHA);
  (await bloqueada.abrir())();
  assert.deepEqual([otra.pasos, tarde.pasos, bloqueada.pasos], [["atrás"], ["atrás"], ["atrás"]]);
});
