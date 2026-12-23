/**
 * Buscar una dirección con mala señal. searchLocations distingue «no hay ese
 * lugar» de «no se pudo buscar», y los dos mapas contestaban lo primero en ambos
 * casos: la persona corregía una dirección que estaba bien escrita.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { buscarPorProp, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

type Respuesta = { results: object[]; outOfCoverage: boolean; reason?: string; error?: "unavailable" | "timeout" };
const NADA: Respuesta = { results: [], outOfCoverage: false };
const LUGAR = { id: "1", name: "Colonia de prueba", fullName: "Colonia de prueba, Puebla", lat: 19.05, lng: -98.2 };

const seguir = () => new Promise((listo) => setImmediate(listo));

async function abrir(archivo: string, buscar: () => Promise<Respuesta>, resolver: () => Promise<object>, t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pintor = pintorDeCliente();
  const buscadas: string[] = [];
  const { default: Mapa } = await cargarReal<{ default: (props: object) => unknown }>(archivo, {
    stubs: {
      react: { ...pintor.react, useCallback: (fn: unknown) => fn, startTransition: (hacer: () => void) => hacer() },
      "next/dynamic": { default: () => () => null },
      "@/hooks/use-mapkit": { useMapKit: () => ({ isReady: true, isAvailable: true, retryWaitSeconds: 0, retry: () => {} }) },
      "@/hooks/useGeolocation": { useGeolocation: () => ({ state: { status: "idle" } }) },
      "@/lib/geo/cobertura": { useReglaCobertura: () => ({ modo: "pais" }) },
      "@/lib/geo/apple-geocoder": { reverseGeocodeWithApple: async () => null },
      "@/lib/geo/location-search": {
        clasificarResultado: () => "ok",
        searchLocations: (texto: string) => { buscadas.push(texto); return buscar(); },
        resolveLocationCoordinates: resolver,
      },
    },
  });
  const pintado = pintor.montar(Mapa, { onChange: () => {} });
  const esperar = async () => {
    t.mock.timers.tick(350);
    await seguir();
  };
  return {
    buscadas, esperar,
    leer: () => textoDe(pintado.arbol()),
    botones: () => pintado.botones(),
    tocar: (nombre: string) => pintado.tocar(nombre),
    escribir: async (texto: string) => {
      const [campo] = buscarPorProp(pintado.arbol(), "type", "text");
      (campo?.onChange as (evento: object) => void)({ target: { value: texto } });
      await esperar();
    },
  };
}

for (const [archivo, sinResultados] of [
  ["components/map/location-picker.tsx", "No se encontraron ubicaciones para esa búsqueda."],
  ["components/map/onboarding-location-map.tsx", "No encontramos lugares con ese nombre."],
] as const) {
  for (const [caso, falla] of [
    ["falla", async () => ({ ...NADA, error: "unavailable" as const })],
    ["tarda demasiado", async () => ({ ...NADA, error: "timeout" as const })],
    ["lanza un error", async () => { throw new Error("sin red"); }],
  ] as const) {
    test(`${archivo}: si la búsqueda ${caso}, lo dice y se puede repetir`, async (t) => {
      let buscar: () => Promise<Respuesta> = falla;
      const mapa = await abrir(archivo, () => buscar(), async () => LUGAR, t);
      await mapa.escribir("Colonia de prueba");
      assert.match(mapa.leer(), /No pudimos buscar\. Intenta de nuevo\./);
      assert.ok(!mapa.leer().includes(sinResultados));

      buscar = async () => ({ ...NADA, results: [LUGAR] });
      await mapa.tocar("Reintentar búsqueda");
      await mapa.esperar();
      assert.deepEqual(mapa.buscadas, ["Colonia de prueba", "Colonia de prueba"]);
      assert.doesNotMatch(mapa.leer(), /No pudimos buscar/);
      assert.match(mapa.leer(), /Colonia de prueba/);
    });
  }

  test(`${archivo}: si de verdad no hay ese lugar, el aviso de siempre`, async (t) => {
    const mapa = await abrir(archivo, async () => NADA, async () => LUGAR, t);
    await mapa.escribir("Lugar inventado");
    assert.ok(mapa.leer().includes(sinResultados));
    assert.ok(!mapa.botones().includes("Reintentar búsqueda"));
  });

  test(`${archivo}: si se elige un resultado y no se pudo ubicar, tampoco dice que no existe`, async (t) => {
    const mapa = await abrir(archivo, async () => ({ ...NADA, results: [LUGAR] }), async () => ({ ...LUGAR, needsResolution: true }), t);
    await mapa.escribir("Colonia de prueba");
    const elegir = mapa.botones().find((nombre) => nombre.startsWith("Colonia de prueba"));
    await mapa.tocar(elegir ?? "");
    assert.match(mapa.leer(), /No pudimos buscar\. Intenta de nuevo\./);
  });
}
