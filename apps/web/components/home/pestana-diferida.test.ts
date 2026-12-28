/**
 * Las pestañas de Inicio bajan su código al tocarlas. Si el archivo no llega, eso no puede tirar la página.
 *
 * React guarda el primer fallo de una pieza diferida y ya no la vuelve a pedir: sin señal un instante, la página
 * entera se cambiaba por la de error. Aquí el fallo se vuelve un aviso dentro de la pestaña, con «Reintentar».
 *
 * Y si la página se abre directo en una, lo que pintó el servidor se queda en su sitio mientras baja, y también si no
 * llega. Que se vea así lo miran, en Chrome, scripts/test-pestana-del-servidor-browser.ts y, con la app compilada,
 * tests/primera-visita.spec.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ComponentType, ReactElement } from "react";
import { buscarElementos, cargarReal, espia } from "../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

const Feed = () => null;

interface Aviso { texto: string; boton: string; tocar: () => void }
type AlTocar = (evento: { touches: { length: number } }) => void;

async function pestana() {
  const pintor = pintorDeCliente();
  const { react, correr } = conEfectos(pintor.react);
  const reportarError = espia();
  let repintadas = 0;
  const avisos = new Map<number, Aviso>();
  let puestos = 0;
  const alTocar = new Map<string, AlTocar>();
  const conFetch: string[] = [];
  let hayRed = true;
  const { bajarPestana, PestanaDelServidor } = await cargarReal<typeof import("./pestana-diferida")>("components/home/pestana-diferida.tsx", {
    stubs: {
      react: {
        ...react,
        startTransition: (cambio: () => void) => cambio(),
        useSyncExternalStore: (suscribir: (avisar: () => void) => void, leer: () => unknown) => {
          suscribir(() => { repintadas += 1; });
          return leer();
        },
      },
      "@/lib/observability/reportar": { reportarError },
      sonner: {
        toast: {
          // Como el de verdad, se cierra al tocar su botón.
          error: (texto: string, { action }: { action: { label: string; onClick: () => void } }) => {
            const este = ++puestos;
            avisos.set(este, { texto, boton: action.label, tocar: () => { avisos.delete(este); action.onClick(); } });
            return este;
          },
          dismiss: (aviso: number) => { avisos.delete(aviso); },
        },
      },
    },
    globales: {
      window: {
        addEventListener: (gesto: string, avisar: AlTocar) => { alTocar.set(gesto, avisar); },
        removeEventListener: (gesto: string) => { alTocar.delete(gesto); },
      },
      fetch: async (archivo: string) => {
        conFetch.push(archivo);
        if (!hayRed) throw new TypeError("Load failed");
      },
    },
  });
  let llega = async (): Promise<ComponentType<{ zona: string }>> => { throw new Error("ChunkLoadError"); };
  let pedidas = 0;
  const cargar = bajarPestana(() => { pedidas += 1; return llega(); });
  return {
    cargar,
    bajarPestana,
    PestanaDelServidor,
    correr,
    pedidas: () => pedidas,
    repintadas: () => repintadas,
    reportes: reportarError.llamadas,
    /** Con qué responde la red desde ahora. */
    red: (respuesta: typeof llega) => { llega = respuesta; },
    conFetch,
    cortarFetch: () => { hayRed = false; },
    montar: <P>(Pieza: ComponentType<P>, props: P) => pintor.montar(Pieza as (props: P) => ReactElement, props),
    /** Los avisos flotantes que siguen a la vista. */
    avisos: () => [...avisos.values()],
    dedos: (gesto: string, length: number) => alTocar.get(gesto)?.({ touches: { length } }),
    escucha: () => [...alTocar.keys()],
  };
}

const zona = { zona: "centro" };

test("si el código llega, la pestaña es la de siempre", async () => {
  const { cargar, red } = await pestana();
  red(async () => Feed);
  assert.equal(await cargar(), Feed);
});

test("fuera de Inicio dice lo suyo y se reporta de donde es", async () => {
  const { bajarPestana, montar, reportes } = await pestana();
  const pintada = montar(await bajarPestana<typeof zona>(async () => { throw new Error("ChunkLoadError"); }, { aviso: "No pudimos cargar el mapa.", action: "ubicacion" })(), zona);
  assert.match(textoDe(pintada.arbol()), /^No pudimos cargar el mapa\./);
  assert.deepEqual((reportes[0] as unknown as [unknown, { tags: { action: string } }])[1].tags.action, "ubicacion");
});

test("si no llega lo dice, y «Reintentar» la pinta ahí mismo", async () => {
  const { cargar, red, montar, pedidas, reportes } = await pestana();
  const pintada = montar(await cargar(), zona);
  assert.equal(reportes.length, 1, "queda en Sentry");
  assert.match(textoDe(pintada.arbol()), /No pudimos abrir esta pestaña\. Revisa tu conexión e intenta de nuevo\./);
  assert.deepEqual(pintada.botones(), ["Reintentar"]);

  await pintada.tocar("Reintentar");
  assert.deepEqual([pedidas(), pintada.botones()], [2, ["Reintentar"]], "sigue sin señal");

  let responder: (pieza: typeof Feed) => void = () => {};
  red(() => new Promise((listo) => { responder = listo; }));
  const tocado = pintada.tocar("Reintentar");
  assert.deepEqual(pintada.botones(), ["Reintentando…"]);
  assert.equal(buscarElementos(pintada.arbol(), "button")[0]!.props?.disabled, undefined, "desactivado soltaria el foco");
  responder(Feed);
  await tocado;
  assert.deepEqual(buscarElementos(pintada.arbol(), Feed).map(({ props }) => props), [zona]);
});

test("con el aviso puesto, volver a tocar la pestaña también la abre", async () => {
  const { cargar, red, montar, repintadas } = await pestana();
  const pintada = montar(await cargar(), zona);
  assert.deepEqual(pintada.botones(), ["Reintentar"]);
  red(async () => Feed);
  await cargar();
  assert.equal(repintadas(), 1, "el aviso se entera");
  assert.equal(buscarElementos(pintada.arbol(), Feed).length, 1);
});

test("pedirla dos veces a la vez es una sola descarga y, si falla, un solo reporte", async () => {
  const { cargar, pedidas, reportes } = await pestana();
  await Promise.all([cargar(), cargar()]);
  assert.deepEqual([pedidas(), reportes.length], [1, 1]);
});

/** Como falla webpack: dice qué archivo no llegó. */
const noLlegoEl = (request: string) => Object.assign(new Error("ChunkLoadError"), { request });

test("si falló la descarga adelantada, se pide de otro modo y se vuelve a intentar sola", async () => {
  // Safari se queda con ella: sin eso, ni «Reintentar» volvía a pedir el archivo.
  const { cargar, red, pedidas, reportes, conFetch } = await pestana();
  red(async () => { red(async () => Feed); throw noLlegoEl("/_next/siguiendo.js"); });
  assert.equal(await cargar(), Feed);
  assert.deepEqual([conFetch, pedidas(), reportes.length], [["/_next/siguiendo.js"], 2, 0]);
});

test("si tampoco así llega, se reporta una vez, con el primer fallo", async () => {
  const { cargar, red, pedidas, reportes, cortarFetch } = await pestana();
  const fallo = noLlegoEl("/_next/siguiendo.js");
  red(async () => { throw fallo; });
  cortarFetch();
  await cargar();
  assert.deepEqual([pedidas(), reportes.map(([error]) => error)], [1, [fallo]]);
});

/** La página se abrió directo en la pestaña. `seVe`: el HTML como llegó, o ya la de verdad. */
async function abiertaDirecto(red: () => Promise<typeof Feed>) {
  const { PestanaDelServidor, montar, correr, ...resto } = await pestana();
  resto.red(red);
  const pintada = montar(PestanaDelServidor, { bajar: resto.cargar, children: "la de verdad" });
  const seVe = () => {
    const arbol = pintada.arbol();
    correr();
    return buscarElementos(arbol, "div")[0]!.props?.dangerouslySetInnerHTML ? "el HTML" : textoDe(arbol);
  };
  assert.equal(seVe(), "el HTML");
  return { ...resto, seVe, unRato: () => new Promise((listo) => setTimeout(listo, 5)) };
}

test("lo que ya venía en el HTML se queda como llegó hasta tener su código", async () => {
  let llega: (pieza: typeof Feed) => void = () => {};
  const { seVe, unRato, avisos, escucha } = await abiertaDirecto(() => new Promise((listo) => { llega = listo; }));
  await unRato();
  assert.equal(seVe(), "el HTML");
  llega(Feed);
  await unRato();
  assert.equal(seVe(), "la de verdad");
  assert.deepEqual([avisos(), escucha()], [[], []]);
});

test("si su código no llega, lo que se está leyendo se queda ahí y un aviso ofrece «Reintentar»", async () => {
  const { seVe, unRato, avisos, red } = await abiertaDirecto(async () => { throw new Error("ChunkLoadError"); });
  for (const vez of ["la primera", "al reintentar sin señal"]) {
    await unRato();
    assert.equal(seVe(), "el HTML", vez);
    assert.deepEqual(avisos().map(({ texto, boton }) => [texto, boton]), [["Esta pestaña no terminó de cargar. Revisa tu conexión e intenta de nuevo.", "Reintentar"]], vez);
    if (vez === "la primera") avisos()[0]!.tocar();
  }
  red(async () => Feed);
  avisos()[0]!.tocar();
  await unRato();
  assert.equal(seVe(), "la de verdad");
  assert.deepEqual(avisos(), []);
});

test("si el código acaba llegando por otro lado, el siguiente toque la cambia y quita el aviso", async () => {
  const { seVe, unRato, avisos, red, cargar, dedos } = await abiertaDirecto(async () => { throw new Error("ChunkLoadError"); });
  await unRato();
  assert.equal(avisos().length, 1);
  red(async () => Feed);
  await cargar();
  dedos("touchend", 0);
  await unRato();
  assert.equal(seVe(), "la de verdad");
  assert.deepEqual(avisos(), []);
});

test("con un dedo en la pantalla espera a que se levante", async () => {
  const { seVe, unRato, dedos } = await abiertaDirecto(async () => Feed);
  dedos("touchstart", 1);
  await unRato();
  assert.equal(seVe(), "el HTML", "quitar lo que toca deja el gesto a medias");
  dedos("touchend", 0);
  await unRato();
  assert.equal(seVe(), "la de verdad");
});
