/**
 * Contrato con react-easy-crop: lo que el repo usa de la libreria.
 *
 * Dos pantallas recortan con ella: «Publicar» (la foto y la portada del video)
 * y la foto de perfil. Aqui no hay navegador, asi que el recortador real se
 * monta a mano: recibe un contenedor y un medio con medidas, y se le avisa de
 * lo mismo que le avisarian React (montar, props nuevas, desmontar) y el
 * navegador (el medio cargo, la rueda, el arrastre). Lo que emite vuelve al
 * componente real del repo, cargado tal cual esta, hasta el corte que se guarda.
 *
 * Se prueban sus dos empaquetados: el que carga Node con require y el que
 * empaqueta webpack con import. No cubre lo que solo se ve en pantalla: el
 * aspecto, la fluidez ni los gestos en un telefono de verdad.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import type { NextConfig } from "next";
import type { Area } from "react-easy-crop";
import type { CropArea } from "./crop-image";
import { WEB, buscarElementos, cargarReal, espia } from "./pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "./pruebas/pintar-cliente";

type Props = Record<string, unknown>;

/** Lo que React le pide a un componente de clase: el montaje no usa nada propio de la libreria. */
interface ComponenteDeClase {
  props: Props;
  state: object;
  setState(parcial: object, alTerminar?: () => void): void;
  render(): unknown;
  componentDidMount(): void;
  componentDidUpdate(anteriores: Props): void;
  componentWillUnmount(): void;
}
interface ClaseRecortador {
  new (props: Props): ComponenteDeClase;
  defaultProps: Props;
}
interface Libreria {
  default: ClaseRecortador;
}

const requireWeb = createRequire(path.join(WEB, "package.json"));

const EMPAQUETADOS: Array<[nombre: string, cargar: () => Promise<Libreria>]> = [
  ["require, el que carga Node", async () => requireWeb("react-easy-crop") as Libreria],
  ["import, el que empaqueta webpack", async () => (await import("react-easy-crop")) as unknown as Libreria],
];

/** El lado del cuadro del recortador en un telefono de 375 px: 375 menos 16 de margen por lado. */
const LADO = 343;
/** Donde queda ese cuadro en la pantalla, y su centro. */
const CUADRO = { left: 16, top: 120, width: LADO, height: LADO };
const CENTRO = { clientX: CUADRO.left + LADO / 2, clientY: CUADRO.top + LADO / 2 };

/** Una foto apaisada de 1600 x 1200 y un video vertical de 1080 x 1920, ya encogidos al cuadro. */
const FOTO = { naturalWidth: 1600, naturalHeight: 1200, offsetWidth: 343, offsetHeight: 257, complete: false };
const VIDEO = { videoWidth: 1080, videoHeight: 1920, offsetWidth: 193, offsetHeight: 343 };

/* ------------------------------------------------------------------ */
/*  Un navegador de mentira, lo justo para montar el recortador        */
/* ------------------------------------------------------------------ */

type Oyente = (evento: object) => void;

/** Algo que escucha eventos, como un nodo o la ventana: guarda sus oyentes para dispararlos. */
function conOyentes() {
  const oyentes = new Map<string, Set<Oyente>>();
  return {
    addEventListener(tipo: string, oyente: Oyente) {
      oyentes.set(tipo, (oyentes.get(tipo) ?? new Set<Oyente>()).add(oyente));
    },
    removeEventListener(tipo: string, oyente: Oyente) {
      oyentes.get(tipo)?.delete(oyente);
    },
    disparar(tipo: string, evento: object) {
      for (const oyente of [...(oyentes.get(tipo) ?? [])]) oyente(evento);
    },
  };
}

interface EtiquetaFalsa {
  etiqueta: string;
  atributos: Record<string, string>;
  innerHTML: string;
  parentNode: { removeChild(nodo: EtiquetaFalsa): void } | null;
  setAttribute(nombre: string, valor: string): void;
}

/**
 * Un documento con su <head> y una ventana. La libreria los busca como
 * globales al crearse, asi que se ponen mientras dura el montaje y se retiran
 * al desmontar. Los temporizadores no corren: aqui nada espera.
 */
function navegadorFalso() {
  const enHead: EtiquetaFalsa[] = [];
  const head = {
    appendChild(nodo: EtiquetaFalsa) {
      enHead.push(nodo);
      nodo.parentNode = head;
    },
    removeChild(nodo: EtiquetaFalsa) {
      enHead.splice(enHead.indexOf(nodo), 1);
      nodo.parentNode = null;
    },
  };
  const documento = {
    ...conOyentes(),
    head,
    createElement(etiqueta: string): EtiquetaFalsa {
      const atributos: Record<string, string> = {};
      return { etiqueta, atributos, innerHTML: "", parentNode: null, setAttribute: (nombre, valor) => { atributos[nombre] = valor; } };
    },
  };
  const ventana = {
    ...conOyentes(),
    setTimeout: () => 0,
    requestAnimationFrame(pintar: () => void) {
      pintar();
      return 0;
    },
    cancelAnimationFrame() {},
  };
  const globales = globalThis as { document?: unknown; window?: unknown };
  Object.assign(globales, { document: documento, window: ventana });
  return {
    documento,
    enHead,
    retirar() {
      delete globales.document;
      delete globales.window;
    },
  };
}

/** Las clases de un elemento pintado. */
const clasesDe = (elemento: { props?: Props } | undefined) => String(elemento?.props?.className ?? "").split(/\s+/);

/**
 * Monta el recortador de la libreria con las props que le pasa el repo.
 * Cada funcion que el repo le pasa se anota en `avisos` al llamarla, y se llama.
 */
function montar(Recortador: ClaseRecortador, propsDelRepo: Props, medio: object) {
  const navegador = navegadorFalso();
  const avisos: Array<[aviso: string, ...datos: unknown[]]> = [];
  // Un componente de clase recibe sus defaultProps de React al montarse, no al crear el elemento.
  const conAvisos = (props: Props): Props => ({
    ...Recortador.defaultProps,
    ...Object.fromEntries(
      Object.entries(props).map(([nombre, valor]) => [
        nombre,
        typeof valor === "function"
          ? (...datos: unknown[]) => {
              avisos.push([nombre, ...datos]);
              return (valor as (...argumentos: unknown[]) => unknown)(...datos);
            }
          : valor,
      ]),
    ),
  });

  const recortador = new Recortador(conAvisos(propsDelRepo));
  // Sin React que lo agende, el estado se aplica al momento, que es como acaba.
  recortador.setState = (parcial, alTerminar) => {
    recortador.state = { ...recortador.state, ...parcial };
    alTerminar?.();
  };

  const contenedor = { ...conOyentes(), getBoundingClientRect: () => CUADRO };
  const arbol = () => recortador.render() as { props: Props };
  const medioPintado = () => [...buscarElementos(arbol(), "img"), ...buscarElementos(arbol(), "video")][0]!;

  try {
    // Como React al montar: entrega el contenedor y el medio, y avisa.
    (arbol().props.ref as (nodo: object) => void)(contenedor);
    (medioPintado().props!.ref as { current: unknown }).current = medio;
    recortador.componentDidMount();
  } catch (error) {
    navegador.retirar();
    throw error;
  }

  return {
    avisos,
    /** Las etiquetas <style> que hay en el <head> en cada momento. */
    estilos: navegador.enHead,
    /** Los atributos de las que puso al montar. */
    estilosAlMontar: navegador.enHead.map((etiqueta) => ({ ...etiqueta.atributos })),
    arbol,
    medioPintado,
    /** El marco del recorte; no se pinta hasta que el medio carga. */
    marco: () => buscarElementos(arbol(), "div").find((div) => clasesDe(div).includes("reactEasyCrop_CropArea")),
    /** Lo ultimo que la libreria le aviso al repo con ese nombre. */
    ultimo: (aviso: string) => avisos.findLast(([nombre]) => nombre === aviso)?.slice(1),
    /** Como React cuando el repo se vuelve a pintar: props nuevas y aviso. */
    actualizar(props: Props) {
      const anteriores = recortador.props;
      recortador.props = conAvisos(props);
      recortador.componentDidUpdate(anteriores);
    },
    /** El navegador avisa que la foto cargo o que llegaron los metadatos del video. */
    cargarMedio() {
      const pintado = medioPintado();
      (pintado.props![pintado.type === "img" ? "onLoad" : "onLoadedMetadata"] as () => void)();
    },
    /** Un dedo arrastra desde el centro; `alMover` es el momento en que el repo guarda la posicion nueva. */
    arrastrar(haciaLaDerecha: number, alMover: () => void) {
      const dedo = (corrido: number) => ({ touches: [{ ...CENTRO, clientX: CENTRO.clientX + corrido }], preventDefault() {} });
      (arbol().props.onTouchStart as Oyente)(dedo(0));
      navegador.documento.disparar("touchmove", dedo(haciaLaDerecha));
      alMover();
      navegador.documento.disparar("touchend", {});
    },
    /** Dos dedos, a los lados del centro, se separan o se juntan. */
    pellizcar(separados: number, hasta: number, alMover: () => void) {
      const dedos = (separacion: number) => ({
        touches: [-1, 1].map((lado) => ({ ...CENTRO, clientX: CENTRO.clientX + (lado * separacion) / 2 })),
        preventDefault() {},
      });
      (arbol().props.onTouchStart as Oyente)(dedos(separados));
      navegador.documento.disparar("touchmove", dedos(hasta));
      alMover();
      navegador.documento.disparar("touchend", {});
    },
    /** La rueda del raton, con el puntero en el centro. */
    rueda(deltaY: number) {
      contenedor.disparar("wheel", { ...CENTRO, deltaY, preventDefault() {} });
    },
    desmontar() {
      recortador.componentWillUnmount();
      navegador.retirar();
    },
  };
}

/* ------------------------------------------------------------------ */
/*  Las pantallas del repo, cargadas tal cual                          */
/* ------------------------------------------------------------------ */

const CORTE = new Blob(["corte"], { type: "image/jpeg" });

const PANTALLAS = {
  perfil: {
    archivo: "components/profile/avatar-cropper-modal.tsx",
    componente: "AvatarCropperModal",
    props: { open: true, imageSrc: "blob:foto-de-perfil" },
    medio: FOTO,
  },
  foto: {
    archivo: "components/product/product-media-cropper.tsx",
    componente: "ProductMediaCropper",
    props: { open: true, mediaSrc: "blob:foto", mediaType: "image" },
    medio: FOTO,
  },
  video: {
    archivo: "components/product/product-media-cropper.tsx",
    componente: "ProductMediaCropper",
    props: { open: true, mediaSrc: "blob:video", mediaType: "video", originalFile: new File(["v"], "video.mp4") },
    medio: VIDEO,
  },
} as const;

/** Abre el recortador de una pantalla y lo une con el de la libreria. */
async function abrir(cual: keyof typeof PANTALLAS, Recortador: ClaseRecortador) {
  const { archivo, componente, props, medio } = PANTALLAS[cual];
  const pintor = pintorDeCliente();
  type Efecto = { deps?: unknown[]; limpiar?: () => void };
  const efectos: Efecto[] = [];
  let turno = 0;
  let porCorrer: Array<{ numero: number; deps?: unknown[]; efecto: () => void | (() => void) }> = [];

  const cortes = espia<[origen: string, recorte: CropArea, opciones?: { signal?: AbortSignal }]>();
  const cortar = async (...corte: Parameters<typeof cortes>) => {
    cortes(...corte);
    return CORTE;
  };
  const errores = espia<[aviso: string]>();
  const entregas = espia<[entrega: unknown]>();
  const cancelaciones = espia();

  const modulo = await cargarReal<Record<string, (props: Props) => unknown>>(archivo, {
    stubs: {
      react: {
        ...pintor.react,
        useCallback: (funcion: unknown) => funcion,
        // Como React: un efecto corre al montar y cuando cambia alguna dependencia.
        useEffect: (efecto: () => void | (() => void), deps?: unknown[]) => {
          const numero = turno++;
          const antes = efectos[numero]?.deps;
          if (!deps || !antes || deps.some((dep, i) => !Object.is(dep, antes[i]))) porCorrer.push({ numero, deps, efecto });
        },
      },
      // El recortador se abre en un portal sobre document.body: aqui queda en su sitio.
      "react-dom": { createPortal: (hijos: unknown) => hijos },
      "@/lib/crop-image": { getCroppedBlob: cortar, getCroppedProductBlob: cortar },
      sonner: { toast: { error: errores } },
    },
    aislarEntrada: { reales: ["react-easy-crop"] },
    globales: { document: { body: {} }, setTimeout: () => 0, clearTimeout: () => undefined },
  });

  const vista = pintor.montar(
    (propsDeLaPantalla: Props) => {
      turno = 0;
      porCorrer = [];
      return modulo[componente]!(propsDeLaPantalla);
    },
    { ...props, onCancel: cancelaciones, onSave: async (corte: Blob) => entregas(corte), onCropComplete: entregas },
  );
  /** Pinta y corre los efectos que tocan: primero las limpiezas, luego los nuevos. */
  const pintar = () => {
    const arbol = vista.arbol();
    const cambiaron = porCorrer;
    for (const { numero } of cambiaron) efectos[numero]?.limpiar?.();
    for (const { numero, deps, efecto } of cambiaron) efectos[numero] = { deps, limpiar: efecto() ?? undefined };
    return arbol;
  };
  pintar(); // Monta: hasta que corren sus efectos no abre el portal.

  // El elemento que pinta el repo es siempre el de require: asi lo carga cargarReal.
  const { default: DelRepo } = requireWeb("react-easy-crop") as Libreria;
  const propsDelRecortador = () => {
    const pintados = buscarElementos(pintar(), DelRepo);
    assert.equal(pintados.length, 1, `${componente} pinta un recortador de react-easy-crop`);
    return pintados[0]!.props as Props;
  };

  const propsIniciales = propsDelRecortador();
  const recortador = montar(Recortador, propsIniciales, medio);
  const boton = (nombre: string) => buscarElementos(pintar(), "button").find((candidato) => textoDe(candidato).trim() === nombre);

  return {
    propsIniciales,
    recortador,
    vista,
    cortes: cortes.llamadas,
    errores: errores.llamadas,
    entregas: entregas.llamadas,
    cancelaciones: cancelaciones.llamadas,
    /** Como React: la pantalla se vuelve a pintar y sus props nuevas llegan al recortador. */
    repintar: () => recortador.actualizar(propsDelRecortador()),
    apagado: (nombre: string) => boton(nombre)?.props?.disabled,
    /** Mueve el deslizador de zoom de la pantalla, que no es de la libreria. */
    deslizarZoom(zoom: number) {
      (buscarElementos(pintar(), "input")[0]!.props!.onChange as Oyente)({ target: { value: String(zoom) } });
    },
    cerrar() {
      recortador.desmontar();
      for (const efecto of efectos) efecto?.limpiar?.();
    },
  };
}

/** El area que avisa la libreria: cuatro numeros finitos, ni uno mas. */
function esArea(area: unknown): asserts area is Area {
  assert.deepEqual(Object.keys(area as object).sort(), ["height", "width", "x", "y"]);
  for (const valor of Object.values(area as object)) assert.equal(Number.isFinite(valor), true);
}

const transformacion = (medio: { props?: Props }) => (medio.props!.style as { transform: string }).transform;

/* ------------------------------------------------------------------ */
/*  Lo que exporta                                                     */
/* ------------------------------------------------------------------ */

test("exporta el recortador por defecto, igual en sus dos empaquetados", async () => {
  const [deRequire, deImport] = await Promise.all(EMPAQUETADOS.map(([, cargar]) => cargar()));
  for (const libreria of [deRequire!, deImport!]) {
    // El repo solo usa el default. Los dos ayudantes estan aqui para enterarse si la libreria quita alguno o suma otros.
    assert.deepEqual(Object.keys(libreria).sort(), [
      "default",
      "getInitialCropFromCroppedAreaPercentages",
      "getInitialCropFromCroppedAreaPixels",
    ]);
    const Recortador = libreria.default as ClaseRecortador & { prototype: { isReactComponent?: unknown } };
    assert.ok(Recortador.prototype.isReactComponent, "es un componente de clase de React");

    // Lo que el repo no le pasa y da por hecho: la foto entera a la vista, sin
    // poder sacarla del marco, sin girar y con zoom de rueda en escritorio.
    const { objectFit, restrictPosition, rotation, zoomWithScroll } = Recortador.defaultProps;
    assert.deepEqual(
      { objectFit, restrictPosition, rotation, zoomWithScroll },
      { objectFit: "contain", restrictPosition: true, rotation: 0, zoomWithScroll: true },
    );
  }
  assert.notEqual(deRequire!.default, deImport!.default, "son dos archivos: si fueran el mismo, lo demas probaria uno solo dos veces");
});

/* ------------------------------------------------------------------ */
/*  Las props de cada pantalla y lo que vuelve por onCropAreaChange    */
/* ------------------------------------------------------------------ */

const AVISOS_DE_FOTO = ["onCropAreaChange", "onCropChange", "onZoomChange"];
const soloFunciones = (props: Props) => Object.keys(props).filter((nombre) => typeof props[nombre] === "function").sort();
const sinFunciones = (props: Props) => Object.fromEntries(Object.entries(props).filter(([, valor]) => typeof valor !== "function"));

for (const [empaquetado, cargar] of EMPAQUETADOS) {
  test(`la foto de perfil se recorta en circulo y se guarda su area en pixeles (${empaquetado})`, async () => {
    const perfil = await abrir("perfil", (await cargar()).default);
    const { recortador } = perfil;
    try {
      const { mediaProps, ...resto } = perfil.propsIniciales as { mediaProps: Props } & Props;
      assert.deepEqual([soloFunciones(resto), Object.keys(mediaProps)], [AVISOS_DE_FOTO, ["onError"]]);
      assert.deepEqual(sinFunciones(resto), {
        image: "blob:foto-de-perfil", crop: { x: 0, y: 0 }, zoom: 1, aspect: 1, cropShape: "round", showGrid: false, minZoom: 1, maxZoom: 3,
      });

      // Antes de que la foto cargue no hay marco ni nada que guardar.
      const foto = recortador.medioPintado();
      assert.equal(foto.type, "img");
      assert.equal(foto.props!.onError, mediaProps.onError, "el aviso de una foto dañada llega a la foto");
      assert.equal(foto.props!.src, "blob:foto-de-perfil");
      assert.deepEqual(clasesDe(foto), ["reactEasyCrop_Image", "reactEasyCrop_Contain"]);
      assert.equal(transformacion(foto), "translate(0px, 0px) rotate(0deg) scale(1)");
      assert.deepEqual(clasesDe(recortador.arbol()), ["reactEasyCrop_Container"]);
      assert.equal(recortador.marco(), undefined);
      assert.equal(perfil.apagado("Guardar foto"), true);

      recortador.cargarMedio();
      perfil.repintar();

      // Circulo sin cuadricula, del alto de la foto: con 343 px de ancho mide 257,25 de alto.
      const marco = recortador.marco();
      assert.deepEqual(clasesDe(marco), ["reactEasyCrop_CropArea", "reactEasyCrop_CropAreaRound"]);
      assert.deepEqual(marco!.props!.style, { width: 257.25, height: 257.25 });

      // onCropAreaChange(areaEnPorcentaje, areaEnPixeles): el cuadro del centro de una foto de 1600 x 1200.
      const [enPorcentaje, enPixeles] = recortador.ultimo("onCropAreaChange")!;
      esArea(enPorcentaje);
      esArea(enPixeles);
      assert.deepEqual(enPorcentaje, { x: 12.5, y: 0, width: 75, height: 100 });
      assert.deepEqual(enPixeles, { x: 200, y: 0, width: 1200, height: 1200 });
      assert.equal(perfil.apagado("Guardar foto"), false);

      // El deslizador es de la pantalla: la libreria se entera por la prop zoom y vuelve a avisar.
      perfil.deslizarZoom(2);
      perfil.repintar();
      assert.equal(transformacion(recortador.medioPintado()), "translate(0px, 0px) rotate(0deg) scale(2)");
      const [conZoom, pixelesConZoom] = recortador.ultimo("onCropAreaChange")!;
      esArea(pixelesConZoom);
      assert.deepEqual(conZoom, { x: 31.25, y: 25, width: 37.5, height: 50 });
      assert.deepEqual(pixelesConZoom, { x: 500, y: 300, width: 600, height: 600 });

      // Lo que se corta y se sube es el area en pixeles de la foto original.
      const recorte: CropArea = pixelesConZoom;
      await perfil.vista.tocar("Guardar foto");
      assert.deepEqual(perfil.cortes, [["blob:foto-de-perfil", recorte]]);
      assert.deepEqual(perfil.entregas, [[CORTE]]);
    } finally {
      perfil.cerrar();
    }
  });

  test(`al publicar, la foto se recorta en cuadro y arrastrarla no la saca del marco (${empaquetado})`, async () => {
    const publicar = await abrir("foto", (await cargar()).default);
    const { recortador } = publicar;
    try {
      const { mediaProps, ...resto } = publicar.propsIniciales as { mediaProps: Props } & Props;
      assert.deepEqual([soloFunciones(resto), Object.keys(mediaProps)], [AVISOS_DE_FOTO, ["onError"]]);
      assert.deepEqual(sinFunciones(resto), {
        image: "blob:foto", crop: { x: 0, y: 0 }, zoom: 1, aspect: 1, cropShape: "rect", showGrid: true, minZoom: 1, maxZoom: 3,
      });
      assert.equal(publicar.apagado("Recortar y usar"), true);

      recortador.cargarMedio();
      publicar.repintar();
      assert.deepEqual(clasesDe(recortador.marco()), ["reactEasyCrop_CropArea", "reactEasyCrop_CropAreaGrid"]);
      assert.deepEqual(recortador.ultimo("onCropAreaChange")![1], { x: 200, y: 0, width: 1200, height: 1200 });
      assert.equal(publicar.apagado("Recortar y usar"), false);

      // Cien pixeles a la izquierda es mas de lo que sobra de foto (42,875 por lado): se queda en el borde.
      recortador.arrastrar(-100, publicar.repintar);
      publicar.repintar();
      assert.deepEqual(recortador.ultimo("onCropChange"), [{ x: -42.875, y: 0 }]);
      assert.equal(transformacion(recortador.medioPintado()), "translate(-42.875px, 0px) rotate(0deg) scale(1)");
      assert.deepEqual(recortador.ultimo("onCropAreaChange"), [
        { x: 25, y: 0, width: 75, height: 100 },
        { x: 400, y: 0, width: 1200, height: 1200 },
      ]);

      await publicar.vista.tocar("Recortar y usar");
      assert.equal(publicar.cortes.length, 1);
      const [origen, recorte, opciones] = publicar.cortes[0]!;
      assert.deepEqual([origen, recorte], ["blob:foto", { x: 400, y: 0, width: 1200, height: 1200 }]);
      assert.equal(opciones?.signal instanceof AbortSignal, true);
      assert.deepEqual(publicar.entregas, [[{ type: "image", blob: CORTE }]]);
      assert.deepEqual(publicar.errores, []);
    } finally {
      publicar.cerrar();
    }
  });

  test(`al publicar un video, su portada se encuadra con lo que la pantalla le pide al <video> (${empaquetado})`, async () => {
    const publicar = await abrir("video", (await cargar()).default);
    const { recortador } = publicar;
    try {
      const { mediaProps, ...resto } = publicar.propsIniciales as { mediaProps: Props } & Props;
      assert.deepEqual(soloFunciones(resto), ["onCropAreaChange", "onCropChange", "onMediaLoaded", "onZoomChange"]);
      assert.deepEqual(sinFunciones(resto), {
        video: "blob:video", crop: { x: 0, y: 0 }, zoom: 1, aspect: 1, cropShape: "rect", showGrid: true, minZoom: 1, maxZoom: 3,
      });
      assert.deepEqual(soloFunciones(mediaProps), ["onError", "onLoadedData", "onPlaying"]);
      assert.deepEqual(sinFunciones(mediaProps), { muted: true, playsInline: true, preload: "auto", autoPlay: true });

      // La pantalla busca el <video> dentro de su contenedor y lo congela con sus
      // propios eventos: tienen que llegarle tal cual, con su direccion en un <source>.
      const video = recortador.medioPintado();
      assert.equal(video.type, "video");
      assert.deepEqual(clasesDe(video), ["reactEasyCrop_Video", "reactEasyCrop_Contain"]);
      assert.deepEqual(buscarElementos(video, "source").map((fuente) => fuente.props!.src), ["blob:video"]);
      for (const [nombre, valor] of Object.entries(mediaProps)) assert.equal(video.props![nombre], valor, nombre);
      assert.equal(publicar.apagado("Recortar y usar"), true);

      // Con los metadatos del video (sus medidas, todavia sin fotograma) la
      // libreria avisa onMediaLoaded una sola vez, y ya hay area.
      recortador.cargarMedio();
      publicar.repintar();
      assert.deepEqual(recortador.avisos.filter(([aviso]) => aviso === "onMediaLoaded"), [
        ["onMediaLoaded", { width: 192.9375, height: 343, naturalWidth: 1080, naturalHeight: 1920 }],
      ]);
      assert.deepEqual(recortador.ultimo("onCropAreaChange"), [
        { x: 0, y: 21.875, width: 100, height: 56.25 },
        { x: 0, y: 420, width: 1080, height: 1080 },
      ]);
      assert.equal(publicar.apagado("Recortar y usar"), false);

      // Dos dedos que se separan al doble piden el doble de zoom por onZoomChange, y al soltar hay area nueva.
      recortador.pellizcar(100, 200, publicar.repintar);
      publicar.repintar();
      assert.deepEqual(recortador.ultimo("onZoomChange"), [2]);
      assert.equal(transformacion(recortador.medioPintado()), "translate(0px, 0px) rotate(0deg) scale(2)");
      assert.deepEqual(recortador.ultimo("onCropAreaChange")![1], { x: 270, y: 690, width: 540, height: 540 });

      // Ni los dedos ni la rueda del raton se salen de minZoom y maxZoom.
      recortador.pellizcar(100, 400, publicar.repintar);
      publicar.repintar();
      assert.deepEqual(recortador.ultimo("onZoomChange"), [3]);
      recortador.rueda(100);
      publicar.repintar();
      assert.deepEqual(recortador.ultimo("onZoomChange"), [2.5]);
      recortador.rueda(1000);
      assert.deepEqual(recortador.ultimo("onZoomChange"), [1]);

      // Un video que si se lee ni avisa de error ni se descarta.
      assert.deepEqual([publicar.errores, publicar.cancelaciones], [[], []]);
    } finally {
      publicar.cerrar();
    }
  });

  test(`sus estilos entran por una etiqueta <style> sin nonce y se van al cerrar (${empaquetado})`, async () => {
    const { default: Recortador } = await cargar();
    const hoja = readFileSync(requireWeb.resolve("react-easy-crop/react-easy-crop.css"), "utf8");

    const perfil = await abrir("perfil", Recortador);
    const { estilos } = perfil.recortador;
    try {
      // Ninguna pantalla pide otra cosa: en las listas de props de arriba no hay nonce ni hoja propia.
      assert.equal(estilos.length, 1);
      assert.equal(estilos[0]!.etiqueta, "style");
      assert.deepEqual(estilos[0]!.atributos, { type: "text/css" });
      // Es la misma hoja que el paquete deja importar, con una regla para cada clase que pinta.
      assert.equal(estilos[0]!.innerHTML, hoja);
      perfil.recortador.cargarMedio();
      const pintadas = [perfil.recortador.arbol(), perfil.recortador.medioPintado(), perfil.recortador.marco()].flatMap(clasesDe);
      for (const clase of [...pintadas, "reactEasyCrop_Video", "reactEasyCrop_CropAreaGrid"]) {
        assert.match(hoja, new RegExp(`\\.${clase}\\b[^{}]*\\{`), clase);
      }
    } finally {
      perfil.cerrar();
    }
    assert.equal(estilos.length, 0);

    // Las dos salidas si la politica de contenido dejara de aceptar <style> en linea.
    const conNonce = montar(Recortador, { ...perfil.propsIniciales, nonce: "n0nce" }, FOTO);
    conNonce.desmontar();
    const conHojaPropia = montar(Recortador, { ...perfil.propsIniciales, disableAutomaticStylesInjection: true }, FOTO);
    conHojaPropia.desmontar();
    assert.deepEqual(conNonce.estilosAlMontar, [{ type: "text/css", nonce: "n0nce" }]);
    assert.deepEqual(conHojaPropia.estilosAlMontar, []);
  });
}

test("la politica de contenido de la web deja pasar esa etiqueta <style>", async () => {
  const { default: nextConfig } = await cargarReal<{ default: NextConfig }>("next.config.ts", {
    stubs: {
      "@ducanh2912/next-pwa": { default: () => (config: unknown) => config },
      "@sentry/nextjs": { withSentryConfig: (config: unknown) => config },
      "@next/bundle-analyzer": { default: () => (config: unknown) => config },
    },
  });
  const cabeceras = (await nextConfig.headers!()).find((regla) => regla.source === "/:path*")!.headers;
  const politica = new Map(
    cabeceras.find((cabecera) => cabecera.key === "Content-Security-Policy")!.value.split(";").map((trozo) => {
      const [directiva = "", ...fuentes] = trozo.trim().split(/\s+/);
      return [directiva, fuentes] as const;
    }),
  );
  // A una etiqueta <style> la mide style-src-elem y, si falta, style-src.
  const fuentes = politica.get("style-src-elem") ?? politica.get("style-src") ?? politica.get("default-src") ?? [];
  assert.equal(fuentes.includes("'unsafe-inline'"), true, "sin esto el recortador se queda sin estilos: habria que pasarle nonce o importar su hoja");
  // Con un nonce o un hash en la lista, el navegador deja de hacer caso a 'unsafe-inline'.
  assert.deepEqual(fuentes.filter((fuente) => /^'(nonce|sha\d+)-/.test(fuente)), []);
});
