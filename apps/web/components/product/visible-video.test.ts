/**
 * El video de una publicación se pausa al dejar de verse, menos en pantalla completa. El iPhone no
 * usa la pantalla completa de la página: abre su reproductor y lo dice en el propio video, mientras
 * el hueco de la página cuenta como fuera de la vista.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

async function montar() {
  const pintor = pintorDeCliente();
  const { react, correr, salir } = conEfectos(pintor.react);
  let pausas = 0;
  let avisar: (entradas: object[]) => void = () => assert.fail("nadie mira si se ve");
  let miradas = 0;
  const video = Object.assign(new EventTarget(), { webkitDisplayingFullscreen: undefined as boolean | undefined, pause: () => { pausas += 1; } });
  const documento = Object.assign(new EventTarget(), { fullscreenElement: null as unknown, visibilityState: "visible" });
  const { VisibleVideo } = await cargarReal<{ VisibleVideo: (props: object) => unknown }>("components/product/visible-video.tsx", {
    stubs: { react },
    globales: {
      document: documento,
      window: new EventTarget(),
      IntersectionObserver: class {
        constructor(aviso: (entradas: object[]) => void) { avisar = aviso; }
        observe() { miradas += 1; }
        unobserve() {}
        disconnect() {}
      },
    },
  });
  const pantalla = pintor.montar(VisibleVideo, { src: "https://proyecto.invalid/v.mp4" });
  (buscarElementos(pantalla.arbol(), "video")[0]!.props!.ref as { current: unknown }).current = video;
  correr();
  return {
    video, documento, salir,
    pausas: () => pausas,
    /** Cuántas veces se pidió saber si se ve. */
    miradas: () => miradas,
    seVe: (si: boolean) => avisar([{ isIntersecting: si, intersectionRatio: si ? 1 : 0 }]),
  };
}

test("al dejar de verse se pausa", async () => {
  const { seVe, pausas } = await montar();
  seVe(true);
  assert.equal(pausas(), 0);
  seVe(false);
  assert.equal(pausas(), 1);
});

test("en la pantalla completa del iPhone no se pausa, aunque su hueco ya no se vea", async () => {
  const { video, seVe, pausas } = await montar();
  seVe(true);
  video.webkitDisplayingFullscreen = true;
  video.dispatchEvent(new Event("webkitbeginfullscreen"));
  seVe(false);
  video.dispatchEvent(new Event("play"));
  assert.equal(pausas(), 0);
});

test("en iPhone cuenta desde que empieza a abrirse, sin esperar a que el video lo diga", async () => {
  const { video, seVe, pausas } = await montar();
  seVe(true);
  video.webkitDisplayingFullscreen = false;
  video.dispatchEvent(new Event("webkitbeginfullscreen"));
  seVe(false);
  assert.equal(pausas(), 0);
});

test("al cerrar la del iPhone se vuelve a mirar si se ve: a la vista sigue, y si no, se pausa", async () => {
  for (const [aLaVista, esperadas] of [[true, 0], [false, 1]] as const) {
    const { video, seVe, pausas, miradas } = await montar();
    seVe(true);
    video.webkitDisplayingFullscreen = true;
    video.dispatchEvent(new Event("webkitbeginfullscreen"));
    seVe(false);
    const antes = miradas();
    video.webkitDisplayingFullscreen = false;
    video.dispatchEvent(new Event("webkitendfullscreen"));
    assert.equal(miradas(), antes + 1);
    seVe(aLaVista);
    assert.equal(pausas(), esperadas);
  }
});

test("la pantalla completa de la página sigue contando, y al esconder la app se pausa siempre", async () => {
  const { video, documento, seVe, pausas } = await montar();
  documento.fullscreenElement = video;
  Object.assign(video, { contains: () => false });
  seVe(false);
  assert.equal(pausas(), 0);
  video.webkitDisplayingFullscreen = true;
  documento.visibilityState = "hidden";
  documento.dispatchEvent(new Event("visibilitychange"));
  assert.equal(pausas(), 1);
});
