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
import { conEfectos, pintorDeCliente } from "../lib/pruebas/pintar-cliente";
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

/** Una pestaña: lo que se anota antes de entrar se lee después. */
function pestana() {
  const guardado = new Map<string, string>();
  const sessionStorage = {
    getItem: (clave: string) => guardado.get(clave) ?? null,
    setItem: (clave: string, valor: string) => void guardado.set(clave, valor),
    removeItem: (clave: string) => void guardado.delete(clave),
  };
  /** Un corazón en esa pestaña. */
  return async (productId: string, haySesion: boolean, inicial = false) => {
    const pintor = pintorDeCliente();
    const { react, correr } = conEfectos(pintor.react);
    const pedidos: unknown[][] = [];
    const bien = espia<[string]>();
    const { useFavorite } = await cargarReal<typeof import("./use-favorite")>("hooks/use-favorite.ts", {
      stubs: {
        react: { ...react, useContext: (contexto: unknown) => contexto },
        sonner: { toast: { error: () => undefined, success: bien } },
        "@/app/(marketplace)/favoritos/actions": { toggleFavorite: async (...datos: unknown[]) => { pedidos.push(datos); return { isFavorite: true }; } },
        "@/components/auth/muro-sesion": { useMuroSesion: () => ({ haySesion, pedirSesion: () => haySesion }) },
        "@/components/layout/favorites-provider": {
          useFavorites: () => ({ ready: false, pending: () => false, acquire: () => true, release: () => undefined }),
        },
      },
      globales: { sessionStorage },
    });
    const pantalla = pintor.montar(() => useFavorite(productId, inicial), undefined);
    const leer = () => pantalla.arbol() as ReturnType<typeof useFavorite>;
    leer();
    correr();
    await new Promise((listo) => setImmediate(listo));
    return { pedidos, avisos: bien.llamadas.flat(), tocar: () => leer().toggle(), guardado: () => leer().isFavorite };
  };
}

test("quien toca el corazón sin sesión y entra, ya la encuentra guardada, una sola vez", async () => {
  const abrir = pestana();
  const sinCuenta = await abrir("p1", false);
  await sinCuenta.tocar();
  assert.deepEqual(sinCuenta.pedidos, []);

  assert.deepEqual((await abrir("p2", true)).pedidos, [], "solo la que tocó");
  const alVolver = await abrir("p1", true);
  assert.deepEqual(alVolver.pedidos, [["p1", true]]);
  assert.deepEqual(alVolver.avisos, ["Guardada en tus favoritos."]);
  assert.equal(alVolver.guardado(), true);
  assert.deepEqual((await abrir("p1", true)).pedidos, [], "la ficha pinta dos corazones");
});

test("si ya la tenía guardada no se vuelve a pedir, y abrirla sin haber tocado no guarda nada", async () => {
  const abrir = pestana();
  await (await abrir("p1", false)).tocar();
  assert.deepEqual((await abrir("p1", true, true)).pedidos, []);
  assert.deepEqual((await abrir("p3", true)).pedidos, []);
});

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
