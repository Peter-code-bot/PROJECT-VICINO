/** El mapa avisa del punto que la base rechazaría, con la misma regla, antes de subir las fotos. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarPorProp, cargarReal, espia } from "../pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../pruebas/pintar-cliente";
import { COBERTURA_PAIS, dentroDeCobertura, type ReglaCobertura } from "./cobertura-regla";

const GUATEMALA = { lat: 14.6349, lng: -90.5069 };
const PUEBLA = { lat: 19.0414, lng: -98.2063 };
const EN_MEXICO = { puebla: PUEBLA, tapachula: { lat: 14.9031, lng: -92.2575 }, chetumal: { lat: 18.5036, lng: -88.3055 }, merida: { lat: 20.9674, lng: -89.5926 }, tijuana: { lat: 32.5149, lng: -117.0382 } };
const FUERA = { guatemala: GUATEMALA, belice: { lat: 17.5046, lng: -88.1962 }, bogota: { lat: 4.711, lng: -74.0721 } };
const CERCA: ReglaCobertura = { modo: "radio", centro: PUEBLA, radioKm: 50 };

test("en todo el país: México sí, Guatemala y Belice no", () => {
  for (const [lugar, punto] of Object.entries(EN_MEXICO)) assert.equal(dentroDeCobertura(punto, COBERTURA_PAIS), true, lugar);
  for (const [lugar, punto] of Object.entries(FUERA)) assert.equal(dentroDeCobertura(punto, COBERTURA_PAIS), false, lugar);
});

test("con radio, cuenta la distancia al centro", () => {
  assert.equal(dentroDeCobertura({ lat: 19.06, lng: -98.3 }, CERCA), true);
  assert.equal(dentroDeCobertura({ lat: 19.4326, lng: -99.1332 }, CERCA), false);
});

for (const [regla, fuera] of [[COBERTURA_PAIS, GUATEMALA], [CERCA, { lat: 19.4326, lng: -99.1332 }]] as const) {
  test(`el mapa no toma un punto fuera de la cobertura y lo dice (${regla.modo})`, async () => {
    const pintor = pintorDeCliente();
    const alCambiar = espia<[object | null]>();
    const { default: Mapa } = await cargarReal<{ default: (props: object) => unknown }>("components/map/location-picker.tsx", {
      stubs: {
        react: { ...pintor.react, useCallback: (fn: unknown) => fn, startTransition: (hacer: () => void) => hacer() },
        "next/dynamic": { default: () => () => null },
        "@/hooks/use-mapkit": { useMapKit: () => ({ isReady: true, isAvailable: true, retryWaitSeconds: 0, retry: () => {} }) },
        "@/hooks/useGeolocation": { useGeolocation: () => ({ state: { status: "idle" } }) },
        "@/lib/geo/cobertura": { useReglaCobertura: () => regla },
        "@/lib/geo/apple-geocoder": { reverseGeocodeWithApple: async () => null },
      },
    });
    const pantalla = pintor.montar(Mapa, { initialLat: PUEBLA.lat, initialLng: PUEBLA.lng, onChange: alCambiar });
    const tocarMapa = ({ lat, lng }: { lat: number; lng: number }) =>
      (buscarPorProp(pantalla.arbol(), "draggableMarker", true)[0]!.onMapClick as (lat: number, lng: number) => void)(lat, lng);
    tocarMapa(fuera);
    assert.match(textoDe(pantalla.arbol()), /Ese punto está fuera de la cobertura de VICINO\. Busca otra dirección\./);
    assert.deepEqual(alCambiar.llamadas, []);
    tocarMapa({ lat: 19.05, lng: -98.21 });
    assert.doesNotMatch(textoDe(pantalla.arbol()), /fuera de la cobertura/);
    assert.equal(alCambiar.llamadas.length > 0, true);
  });
}
