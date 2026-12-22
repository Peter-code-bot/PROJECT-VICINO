/**
 * El corazón de favoritos cuando la respuesta se pierde.
 *
 * La acción cambiaba lo que hubiera: si el favorito sí se había guardado y la persona
 * repetía, se lo quitaba. Y el aviso decía «No se pudo» sin saberlo, tapando además el
 * motivo cuando el servidor sí lo daba.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, espia } from "../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../lib/pruebas/pintar-cliente";
import { MENSAJE_OTRA_VERSION } from "../lib/sin-lanzar";

type Resultado = { isFavorite?: boolean; error?: string };

async function corazon(inicial: boolean, respuestas: Array<() => Promise<Resultado>>) {
  const pintor = pintorDeCliente();
  const pedidos: unknown[][] = [];
  const avisos = espia<[string, { action?: { label: string } }?]>();
  const { useFavorite } = await cargarReal<typeof import("./use-favorite")>("hooks/use-favorite.ts", {
    stubs: {
      react: { ...pintor.react, useContext: (contexto: unknown) => contexto },
      sonner: { toast: { error: avisos } },
      "@/app/(marketplace)/favoritos/actions": {
        toggleFavorite: (...datos: unknown[]) => { pedidos.push(datos); return respuestas.shift()!(); },
      },
      "@/components/auth/muro-sesion": { useMuroSesion: () => ({ pedirSesion: () => true }) },
      "@/components/layout/favorites-provider": {
        useFavorites: () => ({ ready: false, pending: () => false, acquire: () => true, release: () => undefined }),
      },
    },
  });
  const pantalla = pintor.montar(() => useFavorite("p1", inicial), undefined);
  const leer = () => pantalla.arbol() as ReturnType<typeof useFavorite>;
  return {
    pedidos,
    avisos: () => avisos.llamadas.map(([texto, opciones]) => [texto, opciones?.action?.label].filter(Boolean)),
    guardado: () => leer().isFavorite,
    tocar: () => leer().toggle(),
  };
}

const cortada = () => Promise.reject(new TypeError("Failed to fetch"));

for (const inicial of [false, true]) {
  test(`si se pierde la respuesta al ${inicial ? "quitarlo" : "guardarlo"}, repetir pide lo mismo y no lo contrario`, async () => {
    const pantalla = await corazon(inicial, [cortada, async () => ({ isFavorite: !inicial })]);
    await pantalla.tocar();
    assert.equal(pantalla.guardado(), inicial, "sin respuesta vuelve a como estaba");
    assert.deepEqual(pantalla.avisos(), [["No pudimos confirmar tu favorito. Toca el corazón otra vez."]]);
    await pantalla.tocar();
    assert.deepEqual(pantalla.pedidos, [["p1", !inicial], ["p1", !inicial]]);
    assert.equal(pantalla.guardado(), !inicial);
  });
}

test("el motivo que da el servidor se dice tal cual", async () => {
  const motivo = "Demasiadas solicitudes. Espera un momento.";
  const pantalla = await corazon(false, [async () => ({ error: motivo })]);
  await pantalla.tocar();
  assert.deepEqual(pantalla.avisos(), [[motivo]]);
  assert.equal(pantalla.guardado(), false);
});

test("si la página es de una versión anterior, repetir no sirve y deja recargar", async () => {
  const pantalla = await corazon(false, [
    () => Promise.reject(Object.assign(new Error("Server Action was not found on the server."), { name: "UnrecognizedActionError" })),
  ]);
  await pantalla.tocar();
  assert.deepEqual(pantalla.avisos(), [[MENSAJE_OTRA_VERSION, "Actualizar"]]);
});
