import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal } from "../../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../../lib/pruebas/pintar-cliente";

type Foto = { alt: string; onError(): void; ref(img: { complete: boolean; naturalWidth: number } | null): void };
const MESA = "https://fotos.test/mesa.jpg";
const Icono = () => null;

async function pintar(primera: string | null) {
  const pintor = pintorDeCliente();
  const { FotoDelProducto } = await cargarReal<typeof import("./foto-del-producto")>("app/(marketplace)/chat/[id]/foto-del-producto.tsx", {
    stubs: { react: { ...pintor.react, useCallback: (f: unknown) => f }, "lucide-react": { Package: Icono } },
  });
  let src = primera;
  const pantalla = pintor.montar(() => FotoDelProducto({ src, children: "M" }), undefined);
  return {
    cambiar: (otra: string | null) => { src = otra; },
    foto: () => buscarElementos(pantalla.arbol(), "img")[0]?.props as unknown as Foto | undefined,
    iconos: () => buscarElementos(pantalla.arbol(), Icono).length,
    texto: () => textoDe(pantalla.arbol()),
  };
}

test("si la foto no carga queda un icono, no la imagen rota; si despues cambia, la nueva si se intenta", async () => {
  const pantalla = await pintar(MESA);
  assert.deepEqual([pantalla.foto()?.alt, pantalla.iconos()], ["", 0], "el nombre del producto ya va al lado");
  pantalla.foto()!.onError();
  assert.deepEqual([pantalla.foto(), pantalla.iconos(), pantalla.texto()], [undefined, 1, ""]);
  pantalla.cambiar("https://fotos.test/nueva.jpg");
  assert.ok(pantalla.foto());
});

test("tambien si fallo antes de que la pagina empezara a responder; una que ya cargo o que viene en camino se queda", async () => {
  for (const [caso, img, iconos] of [
    ["ya habia fallado", { complete: true, naturalWidth: 0 }, 1],
    ["ya habia cargado", { complete: true, naturalWidth: 640 }, 0],
    ["viene en camino", { complete: false, naturalWidth: 0 }, 0],
  ] as const) {
    const pantalla = await pintar(MESA);
    pantalla.foto()!.ref(img);
    pantalla.foto()?.ref(null);
    assert.equal(pantalla.iconos(), iconos, caso);
  }
});

test("sin foto va la inicial", async () => {
  const pantalla = await pintar(null);
  assert.deepEqual([pantalla.foto(), pantalla.iconos(), pantalla.texto()], [undefined, 0, "M"]);
});
