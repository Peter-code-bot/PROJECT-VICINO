/**
 * Los recortadores de fotos en un navegador de verdad, manejados como los maneja una persona.
 *
 * Tres pantallas recortan con react-easy-crop: «Publicar» (la foto y la portada del video), la foto que se cambia
 * desde el perfil (recorte redondo) y la que se sube al completar el perfil, al editarlo o en el alta de vendedor.
 * Aqui se montan los componentes reales con el CSS y la politica de seguridad de contenido de la app, y se comprueba
 * lo que la persona da por hecho: que al aceptar se entrega lo que se veia dentro del marco.
 *
 * Lo que se ve se mide en el DOM: donde esta la foto y donde esta el marco. Lo que se entrega son el area con que el
 * componente manda cortar y el archivo que sale, que se abre para mirarle los colores: las fotos y el video son una
 * rejilla de colores inventada aqui mismo. Nada depende de las clases ni de las cuentas internas de la libreria: la
 * prueba tiene que valer igual con su version siguiente.
 *
 * El proyecto «mobile» (375 px) usa el dedo. El «desktop» comprueba lo mismo con lo que hay en una computadora: el
 * raton en vez del dedo, la rueda en vez del pellizco y achicar la ventana en vez de girar el telefono.
 *
 * No cubre product-form.tsx entero ni la conversion del video, que en la app pasa antes de abrir el recortador (en
 * el telefono, en el navegador o en el servidor): aqui el recortador recibe un WebM tal como sale de la grabadora
 * del navegador.
 */
import { expect, test, type CDPSession, type Locator, type Page } from "@playwright/test";
import sharp from "sharp";
import {
  PALETA,
  TOLERANCIA_PX,
  areaVisible,
  compararConRejilla,
  desplazamientoEsperado,
  diferenciaDeArea,
  huecoEnElMarco,
  pintarRejilla,
  rejillaDeColores,
  type Area,
  type Caja,
} from "../lib/pruebas/recorte-en-pantalla";
import {
  DOCUMENTO,
  prepararPagina,
  type Archivo,
  type Dibujo,
  type Ensayo,
  type Informe,
  type Lectura,
  type PaginaDeRecorte,
} from "./helpers/recortador-pagina";

/** Lo que se espera a que la pagina termine algo antes de darlo por roto. */
const ESPERA = 10_000;

const dibujo = (ancho: number, alto: number, columnas: number, filas: number): Dibujo => ({
  ancho,
  alto,
  rejilla: rejillaDeColores(columnas, filas),
});
const FOTO_VERTICAL = dibujo(900, 1200, 9, 12);
const FOTO_APAISADA = dibujo(1200, 900, 12, 9);
const VIDEO_VERTICAL = dibujo(360, 640, 4, 8);

let pagina: PaginaDeRecorte;
/** Las fotos como archivos PNG, hechos aqui: en el repo no hay ninguna imagen de prueba. */
const fotos = new Map<Dibujo, Buffer>();
const foto = (cual: Dibujo): Buffer => {
  const archivo = fotos.get(cual);
  if (!archivo) throw new Error("esa foto no se preparo en beforeAll");
  return archivo;
};

/**
 * Una hoja de estilos de otro sitio, que la politica de la app no deja cargar. Solo la pide la prueba que comprueba
 * que un rechazo se nota; lo que el navegador diga de ella se aparta de lo demas.
 */
const HOJA_DE_FUERA = "https://estilos-de-fuera.example/hoja.css";
const esDeLaHojaDeFuera = (algo: string): boolean => algo.includes(new URL(HOJA_DE_FUERA).host);

let consola: string[] = [];
let consolaDeLaHojaDeFuera: string[] = [];
let fallosDePagina: string[] = [];
let pedidosDeMas: string[] = [];

/** El recortador con su marco ya pintado. */
type Vista = Lectura & { marco: Caja };

interface Caso {
  nombre: string;
  medio: Dibujo;
  esVideo?: true;
  /** Los textos reales de cada recortador: como se llama su dialogo, su titulo y su boton de aceptar. */
  dialogo: string;
  titulo: string;
  aceptar: string;
  /** La funcion de lib/crop-image.ts con que corta, y como empieza la direccion del medio que le pasa. */
  corta: "getCroppedBlob" | "getCroppedProductBlob";
  origen: RegExp;
  abrir(page: Page, telefono: boolean): Promise<void>;
  /** El lado de la imagen que sale para un corte de ese lado, en pixeles del original: minimo y maximo. */
  lado(corte: number): [minimo: number, maximo: number];
  /**
   * La imagen que sale de la pantalla, cuando ya salio: lo que el recortador le entrega a quien lo abrio o, en la
   * foto de perfil que se sube sola, lo que manda a guardar.
   */
  salida(informe: Informe): Archivo | null | undefined;
  /** Cuantas imagenes entrega y cuantas manda a guardar al aceptar una vez. */
  cuenta: { entregas: number; subidas: number };
}

const enBase64 = (archivo: Buffer): string => archivo.toString("base64");

const PUBLICAR = {
  dialogo: "Ajustar foto o video",
  aceptar: "Recortar y usar",
  corta: "getCroppedProductBlob",
  // Al publicar, el corte sale del tamano del area, hasta 1200 px de lado (IMAGE_MAX_SIDE).
  lado: (corte: number): [number, number] => [Math.min(corte, 1200), Math.min(corte, 1200)],
  salida: (informe: Informe) => informe.entregas[0]?.imagen,
  cuenta: { entregas: 1, subidas: 0 },
} as const;

const CASOS: Caso[] = [
  {
    ...PUBLICAR,
    nombre: "Publicar, foto vertical",
    medio: FOTO_VERTICAL,
    titulo: "Ajusta tu foto",
    origen: /^blob:/,
    abrir: (page) =>
      page.evaluate((png) => (window as unknown as Ensayo).recorte.abrirPublicarFoto(png, "vertical.png"), enBase64(foto(FOTO_VERTICAL))),
  },
  {
    ...PUBLICAR,
    nombre: "Publicar, foto apaisada",
    medio: FOTO_APAISADA,
    titulo: "Ajusta tu foto",
    origen: /^blob:/,
    abrir: (page) =>
      page.evaluate((png) => (window as unknown as Ensayo).recorte.abrirPublicarFoto(png, "apaisada.png"), enBase64(foto(FOTO_APAISADA))),
  },
  {
    ...PUBLICAR,
    nombre: "Publicar, video",
    medio: VIDEO_VERTICAL,
    esVideo: true,
    titulo: "Ajusta tu video",
    // La portada se corta de un fotograma del video, pasado a JPEG.
    origen: /^data:image\/jpeg/,
    abrir: (page) =>
      page.evaluate(
        ([video, paleta]) => (window as unknown as Ensayo).recorte.abrirPublicarVideo(video, paleta),
        [VIDEO_VERTICAL, PALETA] as const,
      ),
  },
  {
    nombre: "Foto de perfil, recorte redondo",
    medio: FOTO_APAISADA,
    dialogo: "Ajusta tu foto de perfil",
    titulo: "Ajusta tu foto de perfil",
    aceptar: "Guardar foto",
    corta: "getCroppedBlob",
    origen: /^data:image\/png/,
    abrir: (page) =>
      page.evaluate((png) => (window as unknown as Ensayo).recorte.abrirPerfilRedondo(png, "perfil.png"), enBase64(foto(FOTO_APAISADA))),
    // Hasta 512 px; el lienzo se queda con la parte entera de la cuenta, que a veces da 511.
    lado: (corte) => (corte <= 512 ? [corte, corte] : [511, 512]),
    salida: (informe) => informe.entregas[0]?.imagen,
    cuenta: { entregas: 1, subidas: 0 },
  },
  {
    nombre: "Foto de perfil al completar o editar el perfil",
    medio: FOTO_VERTICAL,
    dialogo: "Ajustar foto o video",
    titulo: "Ajusta tu foto",
    aceptar: "Recortar y usar",
    corta: "getCroppedProductBlob",
    origen: /^data:image\/png/,
    // Aqui el archivo entra como lo mete la persona: toca «Subir foto» y lo elige.
    async abrir(page, telefono) {
      await page.evaluate(() => (window as unknown as Ensayo).recorte.montarPerfilConRecorte());
      const subir = page.getByRole("button", { name: "Subir foto", exact: true });
      const [selector] = await Promise.all([page.waitForEvent("filechooser"), tocar(subir, telefono)]);
      await selector.setFiles({ name: "perfil.png", mimeType: "image/png", buffer: foto(FOTO_VERTICAL) });
    },
    // Despues del corte, la foto de perfil se guarda a 800 px como mucho.
    lado: (corte) => [Math.min(corte, 800), Math.min(corte, 800)],
    // Avisa a su pantalla cuando la foto ya quedo guardada; antes de eso todavia esta subiendo.
    salida: (informe) => (informe.fotosGuardadas > 0 ? informe.subidas[0]?.imagen : undefined),
    cuenta: { entregas: 0, subidas: 1 },
  },
];

test.describe.configure({ timeout: 60_000 });
test.use({ hasTouch: true });

test.beforeAll(async () => {
  // Solo para este paso: empaquetar en frio, con la maquina ocupada, tarda mas que cualquier prueba.
  test.setTimeout(120_000);
  pagina = await prepararPagina();
  for (const cual of [FOTO_VERTICAL, FOTO_APAISADA]) {
    const pixeles = Buffer.from(pintarRejilla(cual.rejilla, cual));
    fotos.set(cual, await sharp(pixeles, { raw: { width: cual.ancho, height: cual.alto, channels: 3 } }).png().toBuffer());
  }
});

test.beforeEach(async ({ page }) => {
  consola = [];
  consolaDeLaHojaDeFuera = [];
  fallosDePagina = [];
  pedidosDeMas = [];
  page.on("console", (mensaje) => {
    if (mensaje.type() !== "error" && !/content security policy/i.test(mensaje.text())) return;
    const linea = `${mensaje.type()}: ${mensaje.text()}`;
    (esDeLaHojaDeFuera(linea + mensaje.location().url) ? consolaDeLaHojaDeFuera : consola).push(linea);
  });
  page.on("pageerror", (fallo) => fallosDePagina.push(fallo.message));
  // Antes que cualquier script de la pagina, para no perder ni el primer rechazo.
  await page.addInitScript(() => {
    const ventana = window as unknown as Ensayo;
    ventana.violaciones = [];
    document.addEventListener("securitypolicyviolation", (evento) => {
      ventana.violaciones.push(`${evento.effectiveDirective} <- ${evento.blockedURI}`);
    });
  });
  // La politica viaja en la cabecera del documento, tal como la da next.config.ts (ver DOCUMENTO).
  await page.route("**/*", (ruta) => {
    const { pathname } = new URL(ruta.request().url());
    if (pathname === "/") {
      return ruta.fulfill({ contentType: "text/html; charset=utf-8", headers: { "Content-Security-Policy": pagina.politica }, body: DOCUMENTO });
    }
    if (pathname === "/pantalla.js") return ruta.fulfill({ contentType: "text/javascript; charset=utf-8", body: pagina.script });
    if (pathname === "/estilos.css") return ruta.fulfill({ contentType: "text/css; charset=utf-8", body: pagina.estilos });
    pedidosDeMas.push(ruta.request().url());
    return ruta.abort();
  });
  await page.goto("http://vicino.test/");
});

// En todas: ni la politica rechaza nada (los estilos que el recortador inyecta incluidos) ni queda un error suelto.
test.afterEach(async ({ page }) => {
  const violaciones = await page.evaluate(() => (window as unknown as Ensayo).violaciones);
  expect(violaciones.filter((violacion) => !esDeLaHojaDeFuera(violacion)), "la politica de contenido no rechazo nada").toEqual([]);
  expect(consola, "la consola no trae errores ni rechazos de la politica").toEqual([]);
  expect(fallosDePagina, "ningun error sin atrapar en la pagina").toEqual([]);
  expect(pedidosDeMas, "la pagina no le pide nada a la red").toEqual([]);
});

/* ------------------------------------------------------------------ */
/*  Mirar                                                              */
/* ------------------------------------------------------------------ */

const esTelefono = (page: Page): boolean => (page.viewportSize()?.width ?? 0) < 600;

const leer = (page: Page): Promise<Lectura | null> => page.evaluate(() => (window as unknown as Ensayo).recorte.medir());

const texto = ({ x, y, width, height }: Area): string =>
  `x ${x.toFixed(1)}, y ${y.toFixed(1)}, ${width.toFixed(1)} x ${height.toFixed(1)}`;

/**
 * El recortador cuando ya cargo su medio, pinto el marco y dejo de moverse, y ademas cumple `ademas`. Lo que la
 * pantalla hace despues de un gesto tarda algun cuadro: se vuelve a mirar hasta que se cumple, y si no llega, el
 * fallo dice que faltaba.
 */
async function medirQuieto(page: Page, ademas: (vista: Vista) => void = () => {}): Promise<Vista> {
  let vista: Vista | undefined;
  await expect(async () => {
    const antes = await leer(page);
    await page.evaluate(() => (window as unknown as Ensayo).recorte.siguienteCuadro());
    const ahora = await leer(page);
    expect(ahora, "el recortador esta abierto, con su foto o su video").not.toBeNull();
    expect(ahora?.cargado, "la foto ya se pinto, o el video ya se detuvo en su portada").toBe(true);
    expect(ahora?.marco, "el recortador ya pinto el marco").not.toBeNull();
    expect(ahora, "nada se mueve de un cuadro al siguiente").toEqual(antes);
    ademas(ahora as Vista);
    vista = ahora as Vista;
  }).toPass({ timeout: ESPERA });
  if (!vista) throw new Error("no se llego a medir el recortador");
  return vista;
}

/** Medio pixel de pantalla no se ve; mas que eso es fondo asomando dentro del marco. */
function sinHueco(vista: Vista): void {
  expect(huecoEnElMarco(vista), "dentro del marco solo hay foto, nada de fondo").toBeLessThanOrEqual(0.5);
}

/** Cuanto se aparta el centro de una caja del de otra, en pixeles de pantalla. */
const lejosDelCentro = (una: Caja, otra: Caja): number =>
  Math.hypot(una.x + una.ancho / 2 - (otra.x + otra.ancho / 2), una.y + una.alto / 2 - (otra.y + otra.alto / 2));

/** Cuantas veces mas grande se ve el medio que en `base`. */
const zoomVisto = (vista: Lectura, base: Lectura): number => vista.medio.ancho / base.medio.ancho;

/* ------------------------------------------------------------------ */
/*  Tocar                                                              */
/* ------------------------------------------------------------------ */

interface Punto {
  x: number;
  y: number;
}

const centroDe = ({ x, y, ancho, alto }: Caja): Punto => ({ x: Math.round(x + ancho / 2), y: Math.round(y + alto / 2) });

/** Un toque de la persona: con el dedo en el telefono, con el raton en la computadora. */
const tocar = (donde: Locator, telefono: boolean): Promise<void> => (telefono ? donde.tap() : donde.click());

/** Un dedo sobre la pantalla; `id` lo distingue de los demas mientras no se levanta. */
interface Dedo extends Punto {
  id: number;
}

/**
 * Lo que cambia en los dedos que tocan la pantalla: los que se posan (touchStart) o se mueven (touchMove), y nada
 * mas; los que siguen quietos los recuerda Chrome. touchEnd, sin dedos, los levanta todos. De aqui Chrome saca los
 * eventos que el recortador escucha (touchstart en su cuadro, touchmove y touchend en el documento; no usa eventos
 * de puntero), uno por cada dedo que cambia, con todos los dedos puestos en `touches`.
 */
const dedos = (cdp: CDPSession, tipo: "touchStart" | "touchMove" | "touchEnd", cambian: Dedo[]) =>
  cdp.send("Input.dispatchTouchEvent", { type: tipo, touchPoints: cambian.map(({ x, y, id }) => ({ x, y, id })) });

/**
 * Arrastra de `desde` a `hasta` y, antes de soltar, espera `sinSoltar`: una persona levanta el dedo cuando ya vio la
 * foto donde la queria, y el recortador pinta cada movimiento en el cuadro siguiente. Solo cuenta a donde llega: un
 * navegador puede guardarse los primeros movimientos de un dedo que todavia no se aleja de donde toco.
 */
async function arrastrar(page: Page, telefono: boolean, desde: Punto, hasta: Punto, sinSoltar: () => Promise<void>): Promise<void> {
  const camino = [0.25, 0.5, 0.75, 1].map((parte) => ({
    x: Math.round(desde.x + (hasta.x - desde.x) * parte),
    y: Math.round(desde.y + (hasta.y - desde.y) * parte),
  }));
  if (!telefono) {
    await page.mouse.move(desde.x, desde.y);
    await page.mouse.down();
    try {
      for (const punto of camino) await page.mouse.move(punto.x, punto.y);
      await sinSoltar();
    } finally {
      await page.mouse.up();
    }
    return;
  }
  const cdp = await page.context().newCDPSession(page);
  await dedos(cdp, "touchStart", [{ id: 0, ...desde }]);
  try {
    for (const punto of camino) await dedos(cdp, "touchMove", [{ id: 0, ...punto }]);
    await sinSoltar();
  } finally {
    await dedos(cdp, "touchEnd", []);
    await cdp.detach();
  }
}

/** Arrastra y comprueba que el medio siguio al dedo hasta donde le queda foto, ni mas ni menos. */
async function arrastrarLaFoto(page: Page, telefono: boolean, antes: Vista, dedo: { dx: number; dy: number }): Promise<void> {
  const desde = centroDe(antes.marco);
  const esperado = desplazamientoEsperado(antes, dedo);
  expect(Math.hypot(esperado.dx, esperado.dy), "hay foto hacia donde arrastrar").toBeGreaterThan(15);
  await arrastrar(page, telefono, desde, { x: desde.x + dedo.dx, y: desde.y + dedo.dy }, async () => {
    await expect(async () => {
      const ahora = await leer(page);
      expect(ahora, "el recortador sigue abierto").not.toBeNull();
      expect((ahora?.medio.x ?? NaN) - antes.medio.x, "lo que se movio la foto a lo ancho").toBeCloseTo(esperado.dx, 0);
      expect((ahora?.medio.y ?? NaN) - antes.medio.y, "lo que se movio la foto a lo alto").toBeCloseTo(esperado.dy, 0);
    }).toPass({ timeout: ESPERA });
  });
}

/**
 * Dos dedos sobre una linea horizontal, uno a cada lado de `centro`. Cada paso dice a cuantos px del centro queda
 * cada dedo; el primero es donde se posan, uno despues del otro. En cada paso solo se manda el dedo que cambio de
 * sitio y se espera a que la pantalla lo refleje: el recortador calcula cada acercamiento sobre el zoom que ya
 * tiene pintado.
 */
async function pellizcar(
  page: Page,
  centro: Punto,
  pasos: ReadonlyArray<readonly [izquierdo: number, derecho: number]>,
  trasCadaPaso: (separacion: number, alPosarse: number) => Promise<void>,
): Promise<void> {
  const [alPosarse, ...movimientos] = pasos;
  if (!alPosarse) throw new Error("el pellizco necesita donde posar los dedos");
  const enPantalla = ([izquierdo, derecho]: readonly [number, number]): Dedo[] => [
    { id: 0, x: centro.x - izquierdo, y: centro.y },
    { id: 1, x: centro.x + derecho, y: centro.y },
  ];
  const cdp = await page.context().newCDPSession(page);
  let puestos = enPantalla(alPosarse);
  for (const dedo of puestos) await dedos(cdp, "touchStart", [dedo]);
  try {
    for (const paso of movimientos) {
      const ahora = enPantalla(paso);
      await dedos(cdp, "touchMove", ahora.filter((dedo, cual) => dedo.x !== puestos[cual]?.x));
      puestos = ahora;
      await trasCadaPaso(paso[0] + paso[1], alPosarse[0] + alPosarse[1]);
    }
  } finally {
    await dedos(cdp, "touchEnd", []);
    await cdp.detach();
  }
}

/**
 * Gira el telefono (en escritorio, achica la ventana) con el recortador abierto y lo deja como estaba. En las dos
 * posturas el recortador se vuelve a medir y dentro del marco tiene que seguir lo mismo que habia en `antes`.
 */
async function girarYVolver(page: Page, telefono: boolean, antes: Vista): Promise<void> {
  const elegido = areaVisible(antes);
  const derecha = page.viewportSize();
  if (!derecha) throw new Error("la pagina no tiene tamano de pantalla");

  await page.setViewportSize(telefono ? { width: derecha.height, height: derecha.width } : { width: 400, height: derecha.height });
  await medirQuieto(page, (vista) => {
    expect(Math.abs(vista.cuadro.ancho - antes.cuadro.ancho), "el recortador cambio de tamano con la pantalla").toBeGreaterThan(1);
    sinHueco(vista);
    expect(
      diferenciaDeArea(areaVisible(vista), elegido),
      `con la pantalla girada se ve (${texto(areaVisible(vista))}) y se habia elegido (${texto(elegido)})`,
    ).toBeLessThanOrEqual(TOLERANCIA_PX);
  });

  await page.setViewportSize(derecha);
  await medirQuieto(page, (vista) => {
    expect(vista.cuadro.ancho, "el recortador volvio a su tamano").toBeCloseTo(antes.cuadro.ancho, 0);
    expect(
      diferenciaDeArea(areaVisible(vista), elegido),
      `de vuelta se ve (${texto(areaVisible(vista))}) y se habia elegido (${texto(elegido)})`,
    ).toBeLessThanOrEqual(TOLERANCIA_PX);
  });
}

/** Toca el deslizador de zoom a esa parte de su largo y devuelve el valor en que quedo. */
async function moverDeslizador(page: Page, dialogo: Locator, telefono: boolean, parte: number): Promise<number> {
  const deslizador = dialogo.getByRole("slider", { name: "Zoom" });
  const caja = await deslizador.boundingBox();
  if (!caja) throw new Error("el deslizador de zoom no esta en la pantalla");
  const punto = { x: Math.round(caja.x + caja.width * parte), y: Math.round(caja.y + caja.height / 2) };
  if (telefono) await page.touchscreen.tap(punto.x, punto.y);
  else await page.mouse.click(punto.x, punto.y);
  await expect(deslizador, "el deslizador se movio de su sitio").not.toHaveValue("1");
  return Number(await deslizador.inputValue());
}

/* ------------------------------------------------------------------ */
/*  Abrir, aceptar y comparar                                          */
/* ------------------------------------------------------------------ */

async function abrir(page: Page, caso: Caso, telefono: boolean): Promise<{ dialogo: Locator; vista: Vista }> {
  await caso.abrir(page, telefono);
  const dialogo = page.getByRole("dialog", { name: caso.dialogo, exact: true });
  await expect(dialogo.getByRole("heading", { name: caso.titulo, exact: true })).toBeVisible();
  const vista = await medirQuieto(page);
  await expect(dialogo.getByRole("button", { name: caso.aceptar, exact: true }), "con el medio cargado ya se puede aceptar").toBeEnabled();
  // La rejilla cubre el medio de lado a lado: si llegara deformado, los colores no dirian donde cae cada pixel.
  expect(vista.natural.ancho / vista.natural.alto, "el medio llega al recortador con su proporcion").toBeCloseTo(
    caso.medio.ancho / caso.medio.alto,
    2,
  );
  sinHueco(vista);
  return { dialogo, vista };
}

/**
 * Acepta con el boton del recortador y comprueba que lo que entrega es lo que se veia dentro del marco: el area con
 * que manda cortar, las medidas del archivo y sus colores.
 */
async function aceptarYComprobar(page: Page, caso: Caso, telefono: boolean, dialogo: Locator): Promise<void> {
  const vista = await medirQuieto(page);
  sinHueco(vista);
  const visible = areaVisible(vista);

  await tocar(dialogo.getByRole("button", { name: caso.aceptar, exact: true }), telefono);
  await expect(dialogo, "al aceptar, el recortador se cierra").toBeHidden();
  let informe: Informe | undefined;
  await expect(async () => {
    informe = await page.evaluate(() => (window as unknown as Ensayo).recorte.informe());
    expect(caso.salida(informe), "el recortador ya entrego su imagen").toBeTruthy();
  }).toPass({ timeout: ESPERA });
  if (!informe) throw new Error("no se llego a leer lo que entrego el recortador");

  expect(informe.avisos, "sin avisos de error").toEqual([]);
  expect(informe.reportes, "sin errores reportados").toEqual([]);
  expect(informe.cancelados, "aceptar no descarta el archivo").toBe(0);
  expect(
    { entregas: informe.entregas.length, subidas: informe.subidas.length },
    "aceptar una vez entrega una sola imagen",
  ).toEqual(caso.cuenta);
  expect(informe.cortes.map(({ funcion }) => funcion), "corta una sola vez, con la funcion de su pantalla").toEqual([caso.corta]);
  const corte = informe.cortes[0];
  if (!corte) throw new Error("no hay corte que comparar");
  expect(corte.origen, "corta del medio que tenia abierto").toMatch(caso.origen);

  // 1. El area: la que se manda cortar es la que se veia.
  expect(
    diferenciaDeArea(corte.area, visible),
    `manda cortar (${texto(corte.area)}) y dentro del marco se veia (${texto(visible)}), en px del original`,
  ).toBeLessThanOrEqual(TOLERANCIA_PX);
  expect(corte.area.height, "el corte es cuadrado").toBe(corte.area.width);

  // 2. El archivo: un JPEG cuadrado del tamano que le toca a esta pantalla.
  const archivo = caso.salida(informe);
  if (!archivo) throw new Error("no hay imagen que comparar");
  expect(archivo.tipo).toBe("image/jpeg");
  const bytes = Buffer.from(archivo.base64, "base64");
  expect((await sharp(bytes).metadata()).format).toBe("jpeg");
  const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
  const [minimo, maximo] = caso.lado(corte.area.width);
  expect(info.height, "la imagen sale cuadrada").toBe(info.width);
  expect(info.width, `el lado de la imagen para un corte de ${corte.area.width} px`).toBeGreaterThanOrEqual(minimo);
  expect(info.width, `el lado de la imagen para un corte de ${corte.area.width} px`).toBeLessThanOrEqual(maximo);

  // 3. Sus colores: los de las celdas que quedaban dentro del marco, no solo algo del mismo tamano.
  // Cerca del borde de una celda no se compara: 2 px de tolerancia del area, 4 por lo que ya mezclo el medio al
  // llegar (JPEG, o video con el color a media resolucion, que mezcla otros 4) y 4 de la imagen que sale, que valen
  // mas del original si salio encogida.
  const margen = 6 + (4 * corte.area.width) / info.width + (caso.esVideo ? 4 : 0);
  const colores = compararConRejilla(
    { pixeles: data, ancho: info.width, alto: info.height, canales: info.channels },
    visible,
    vista.natural,
    caso.medio.rejilla,
    margen,
  );
  expect(colores.revisados, "se compararon bastantes pixeles de la imagen").toBeGreaterThan(0.15 * info.width * info.height);
  // Medio punto porcentual para algun pixel suelto del JPEG; un corte corrido cambia franjas enteras.
  expect(colores.distintos / colores.revisados, `pixeles con el color de otra celda: ${colores.ejemplos.join("; ")}`).toBeLessThanOrEqual(0.005);

  if (caso.esVideo) {
    // El video no se recorta: se entrega el archivo que se eligio y el segundo de su portada.
    expect(informe.entregas[0]).toMatchObject({ tipo: "video", mismoArchivo: true, segundoPortada: 0.1 });
  }
  if (caso.cuenta.subidas > 0) {
    expect(informe.fotosGuardadas, "le avisa a su pantalla una vez").toBe(1);
    expect(informe.subidas[0]?.cubeta).toBe("avatars");
    expect(informe.subidas[0]?.ruta).toMatch(/^persona-de-prueba\/avatar-\d+\.jpg$/);
    await expect(page.getByAltText("Avatar"), "la foto nueva queda puesta en el perfil").toBeVisible();
  }
}

/* ------------------------------------------------------------------ */
/*  Las pruebas                                                        */
/* ------------------------------------------------------------------ */

for (const caso of CASOS) {
  test.describe(caso.nombre, () => {
    test("al abrir se ve el cuadro mas grande que cabe, centrado, y sin tocar nada eso es lo que se entrega", async ({ page }) => {
      const telefono = esTelefono(page);
      const { dialogo, vista } = await abrir(page, caso, telefono);

      const lado = Math.min(vista.natural.ancho, vista.natural.alto);
      const delCentro: Area = { x: (vista.natural.ancho - lado) / 2, y: (vista.natural.alto - lado) / 2, width: lado, height: lado };
      expect(
        diferenciaDeArea(areaVisible(vista), delCentro),
        `dentro del marco se ve (${texto(areaVisible(vista))}) y el cuadro del centro es (${texto(delCentro)})`,
      ).toBeLessThanOrEqual(TOLERANCIA_PX);
      // El marco, en medio del cuadro negro: sin los estilos que el recortador inyecta quedaria en una esquina.
      expect(lejosDelCentro(vista.marco, vista.cuadro), "el marco esta en el centro del cuadro negro").toBeLessThanOrEqual(0.5);
      await expect(dialogo.getByRole("slider", { name: "Zoom" })).toHaveValue("1");

      await aceptarYComprobar(page, caso, telefono, dialogo);
    });

    test("arrastrar: la foto sigue al dedo hasta su borde, y se entrega lo que quedo en el marco", async ({ page }) => {
      const telefono = esTelefono(page);
      const { dialogo, vista: antes } = await abrir(page, caso, telefono);

      // Sin zoom sobra foto en un solo eje: en ese sigue al dedo y en el otro no tiene a donde ir.
      await arrastrarLaFoto(page, telefono, antes, { dx: -30, dy: 30 });
      const despues = await medirQuieto(page);
      expect(diferenciaDeArea(areaVisible(despues), areaVisible(antes)), "lo que se ve cambio con el arrastre").toBeGreaterThan(20);

      await aceptarYComprobar(page, caso, telefono, dialogo);
    });

    test("Restablecer: la foto vuelve a su centro, y se entrega lo que se ve", async ({ page }) => {
      const telefono = esTelefono(page);
      const { dialogo, vista: alAbrir } = await abrir(page, caso, telefono);
      const restablecer = dialogo.getByRole("button", { name: "Restablecer" });

      await tocar(restablecer, telefono);
      await medirQuieto(page);
      await expect(dialogo.getByRole("button", { name: caso.aceptar, exact: true }), "sin haber movido nada se puede aceptar").toBeEnabled();

      // Solo corrida, sin zoom: es cuando la libreria no avisa por su cuenta de que termino.
      await arrastrarLaFoto(page, telefono, alAbrir, { dx: -30, dy: 30 });
      expect(diferenciaDeArea(areaVisible(await medirQuieto(page)), areaVisible(alAbrir)), "la foto quedo fuera de su centro").toBeGreaterThan(20);
      await tocar(restablecer, telefono);
      await medirQuieto(page, (vista) => {
        expect(diferenciaDeArea(areaVisible(vista), areaVisible(alAbrir)), "se ve lo mismo que al abrir").toBeLessThanOrEqual(TOLERANCIA_PX);
      });

      await aceptarYComprobar(page, caso, telefono, dialogo);
    });
    test("pellizcar con dos dedos (en escritorio, la rueda): acerca y aleja, y se entrega lo que se ve", async ({ page }) => {
      const telefono = esTelefono(page);
      const { dialogo, vista: antes } = await abrir(page, caso, telefono);
      const centro = centroDe(antes.cuadro);

      if (telefono) {
        // De 80 px entre los dedos al doble (el doble de zoom) y de vuelta a 120 (una vez y media).
        const pasos = [[40, 40], [60, 40], [60, 60], [80, 60], [80, 80], [60, 80], [60, 60]] as const;
        await pellizcar(page, centro, pasos, async (separacion, alPosarse) => {
          await expect(async () => {
            const ahora = await leer(page);
            expect(ahora ? zoomVisto(ahora, antes) : NaN, `el zoom con los dedos a ${separacion} px`).toBeCloseTo(separacion / alPosarse, 1);
          }).toPass({ timeout: ESPERA });
        });
      } else {
        // La rueda acerca hacia donde esta el puntero: se pone fuera del centro, y la foto se acomoda sola.
        await page.mouse.move(centro.x + 40, centro.y - 30);
        await page.mouse.wheel(0, -100);
        const acercada = await medirQuieto(page, (vista) => expect(zoomVisto(vista, antes), "la rueda acerca la foto").toBeGreaterThan(1.2));
        await page.mouse.wheel(0, 40);
        await medirQuieto(page, (vista) => {
          expect(zoomVisto(vista, antes), "la rueda, al reves, la aleja").toBeLessThan(zoomVisto(acercada, antes) - 0.05);
        });
      }
      const despues = await medirQuieto(page, (vista) => {
        if (telefono) expect(zoomVisto(vista, antes), "al soltar queda una vez y media mas grande").toBeCloseTo(1.5, 1);
        else expect(zoomVisto(vista, antes), "despues de acercar y alejar sigue acercada").toBeGreaterThan(1.05);
      });
      // El deslizador acompana: marca el zoom que se ve.
      await expect(async () => {
        const marcado = Number(await dialogo.getByRole("slider", { name: "Zoom" }).inputValue());
        expect(marcado, "lo que marca el deslizador").toBeCloseTo(zoomVisto(despues, antes), 1);
      }).toPass({ timeout: ESPERA });

      await aceptarYComprobar(page, caso, telefono, dialogo);
    });

    test("deslizador de zoom: la foto se ve tan grande como marca, y se entrega lo que se ve", async ({ page }) => {
      const telefono = esTelefono(page);
      const { dialogo, vista: antes } = await abrir(page, caso, telefono);

      const marcado = await moverDeslizador(page, dialogo, telefono, 0.6);
      expect(marcado, "tocar el deslizador pasada la mitad acerca").toBeGreaterThan(1.3);
      await medirQuieto(page, (vista) => {
        expect(zoomVisto(vista, antes), "la foto se ve tan grande como marca el deslizador").toBeCloseTo(marcado, 1);
      });

      await aceptarYComprobar(page, caso, telefono, dialogo);
    });

    test("girar el telefono con el recortador abierto (en escritorio, achicar la ventana): con zoom, lo elegido no cambia", async ({ page }) => {
      const telefono = esTelefono(page);
      const { dialogo, vista: alAbrir } = await abrir(page, caso, telefono);

      await moverDeslizador(page, dialogo, telefono, 0.5);
      const antes = await medirQuieto(page, (vista) => expect(zoomVisto(vista, alAbrir), "el deslizador acerco").toBeGreaterThan(1.3));
      await girarYVolver(page, telefono, antes);

      await aceptarYComprobar(page, caso, telefono, dialogo);
    });

    // CON react-easy-crop 5 ESTA PRUEBA FALLA, y es un error de esa version: al cambiar de tamano avisa del area
    // con la posicion de antes del cambio, y el recorte sale corrido respecto de lo que se ve (con la foto en el
    // centro no se nota, por eso la prueba de arriba pasa). La 6 avisa cuando la posicion nueva ya esta puesta.
    test("girar el telefono con la foto corrida de su centro (en escritorio, achicar la ventana): se entrega lo que se ve", async ({ page }) => {
      const telefono = esTelefono(page);
      const { dialogo, vista: alAbrir } = await abrir(page, caso, telefono);

      await moverDeslizador(page, dialogo, telefono, 0.5);
      const conZoom = await medirQuieto(page, (vista) => expect(zoomVisto(vista, alAbrir), "el deslizador acerco").toBeGreaterThan(1.3));
      // Con zoom sobra foto en los dos ejes: sigue al dedo en los dos.
      await arrastrarLaFoto(page, telefono, conZoom, { dx: -60, dy: 40 });
      const antes = await medirQuieto(page);
      expect(diferenciaDeArea(areaVisible(antes), areaVisible(conZoom)), "la foto quedo fuera de su centro").toBeGreaterThan(20);
      await girarYVolver(page, telefono, antes);

      await aceptarYComprobar(page, caso, telefono, dialogo);
    });
  });
}

test("la politica de contenido de la app esta puesta de verdad: un estilo que rechaza se nota", async ({ page }) => {
  // Una hoja de otro sitio no entra en style-src. Si esto no quedara anotado, que las demas pruebas terminen sin
  // rechazos no diria nada.
  await page.evaluate((direccion) => {
    const hoja = document.createElement("link");
    hoja.rel = "stylesheet";
    hoja.href = direccion;
    document.head.append(hoja);
  }, HOJA_DE_FUERA);
  const violaciones = () => page.evaluate(() => (window as unknown as Ensayo).violaciones);
  await expect.poll(violaciones, { message: "el navegador avisa del rechazo, y es de estilos" }).toHaveLength(1);
  expect((await violaciones())[0]).toMatch(/^style-src(-elem)? <- https:\/\/estilos-de-fuera\.example/);
  await expect
    .poll(() => consolaDeLaHojaDeFuera.filter((linea) => /content security policy/i.test(linea)).length, { message: "y lo escribe en la consola" })
    .toBeGreaterThan(0);
  expect(pedidosDeMas, "la hoja rechazada ni se pide").toEqual([]);
});

// Con la letra de siempre no hay que desplazar nada: todo esta a la vista, «Cancelar» incluido.
for (const caso of CASOS.slice(0, 4)) {
  test(`${caso.nombre}: cabe en la pantalla, tambien en una baja y con el telefono girado`, async ({ page }) => {
    const telefono = esTelefono(page);
    const { dialogo } = await abrir(page, caso, telefono);
    const controles: Array<[que: string, donde: Locator]> = [
      ["el titulo", dialogo.getByRole("heading", { name: caso.titulo, exact: true })],
      ["el deslizador de zoom", dialogo.getByRole("slider", { name: "Zoom" })],
      ["el boton Restablecer", dialogo.getByRole("button", { name: "Restablecer" })],
      ["el boton Cancelar", dialogo.getByRole("button", { name: "Cancelar", exact: true })],
      [`el boton ${caso.aceptar}`, dialogo.getByRole("button", { name: caso.aceptar, exact: true })],
    ];
    const derecha = page.viewportSize();
    if (!derecha) throw new Error("la pagina no tiene tamano de pantalla");
    // Las de telefono: la de siempre, la del navegador con sus barras y las dos acostado. Las de computadora: la de
    // siempre y una portatil de 768 px de alto, que con las barras del navegador se queda en unos 620.
    const pantallas = telefono
      ? [derecha, { width: 360, height: 560 }, { width: derecha.height, height: derecha.width }, { width: 667, height: 331 }]
      : [derecha, { width: 1366, height: 620 }];
    for (const pantalla of pantallas) {
      const donde = `a ${pantalla.width} x ${pantalla.height}`;
      await page.setViewportSize(pantalla);
      const vista = await medirQuieto(page, sinHueco);
      for (const [que, control] of controles) await expect(control, `${donde}, ${que} se ve entero`).toBeInViewport({ ratio: 1 });
      expect(Math.min(vista.cuadro.ancho, vista.cuadro.alto), `${donde}, el cuadro del recorte sigue siendo util`).toBeGreaterThan(150);
    }
  });
}

// Con la letra grande del telefono no cabe y la ventana se desplaza. El cuadro queda entonces en otro sitio de la
// pantalla que al abrir, y ahi la foto tiene que seguir al dedo igual, sin que la ventana se mueva con ella.
for (const caso of [CASOS[0]!, CASOS[3]!]) {
  test(`${caso.nombre}: con la letra al doble la ventana se desplaza hasta sus botones, y la foto sigue al dedo`, async ({ page }) => {
    const telefono = esTelefono(page);
    const { dialogo } = await abrir(page, caso, telefono);
    // En una computadora solo falta sitio en una pantalla baja.
    if (!telefono) await page.setViewportSize({ width: 1366, height: 620 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    const alAbrir = await medirQuieto(page, sinHueco);
    // scrollIntoViewIfNeeded mueve tambien una ventana que el dedo no puede mover.
    await expect(dialogo.locator(":scope > div"), "la ventana se deja desplazar").toHaveCSS("overflow-y", "auto");
    for (const nombre of ["Restablecer", "Cancelar", caso.aceptar]) {
      const boton = dialogo.getByRole("button", { name: nombre, exact: true });
      await boton.scrollIntoViewIfNeeded();
      // El navegador desplaza por pixeles enteros: a un boton le puede faltar medio.
      await expect(boton, `el boton ${nombre} se ve entero`).toBeInViewport({ ratio: 0.95 });
    }

    const desplazada = await medirQuieto(page);
    expect(desplazada.cuadro.y, "la ventana se desplazo").toBeLessThan(alAbrir.cuadro.y);
    await arrastrarLaFoto(page, telefono, desplazada, { dx: -30, dy: 30 });
    expect((await medirQuieto(page)).cuadro, "al arrastrar se mueve la foto, no la ventana").toEqual(desplazada.cuadro);
    await aceptarYComprobar(page, caso, telefono, dialogo);
  });
}
