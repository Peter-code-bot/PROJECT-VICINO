/**
 * Session Replay sin coordenadas ni la busqueda del panel de admin. Replay
 * graba URLs por caminos que NO pasan por beforeBreadcrumb ni por beforeSend
 * (leido en @sentry/replay 10.75.2, el que trae @sentry/nextjs 10.75.2):
 *
 * 1. Eventos propios de Replay (rrweb Custom, tipo 5): los spans de
 *    rendimiento navigation.push (description = URL nueva, data.previous =
 *    la anterior), navigation.navigate/reload (la URL de la carga) y
 *    resource.* (la URL de cada imagen, script o snapshot de MapKit), y las
 *    migas. Pasan por la opcion `beforeAddRecordingEvent`, pero SOLO estos:
 *    maybeApplyCallback la aplica si isCustomEvent(event).
 * 2. El evento Meta de rrweb (tipo 4), con `href: window.location.href`, que
 *    se emite en cada checkout (cada 60 s en modo buffer), y el DOM: el
 *    snapshot completo (tipo 2) y las mutaciones (tipo 3) llevan los
 *    atributos href, src, action... ya hechos absolutos. Ninguna opcion
 *    publica de Replay los ve. `maskAttributes: ["href"]` NO sirve: en esta
 *    version transformAttribute de rrweb devuelve href y src (absolutizados)
 *    ANTES de llamar a maskAttributeFn, asi que nunca se enmascaran.
 * 3. El `replay_event` (urls visitadas y request.url) no pasa por beforeSend:
 *    prepareReplayEvent llama a prepareEvent, que SI corre los procesadores
 *    de las integraciones (processEvent).
 *
 * La opcion soportada mas segura para 2 es el transporte (`transport` de
 * Sentry.init): todo lo que sale del navegador pasa por el, y en el sobre
 * de Replay la grabacion es JSON. Con `useCompression: false` el SDK no la
 * comprime en su worker; transporteConSaneoDeReplay la lee, limpia cada URL de
 * cada evento con las mismas funciones que el resto (saneo-url.ts) y la
 * comprime despues con CompressionStream, asi que pesa lo mismo que antes. Si
 * una grabacion no se puede leer o limpiar, NO se manda (se cuenta como
 * descartada): mejor perder un replay que mandarlo sin revisar. 1 y 3 se
 * limpian ademas en su propio gancho, con la misma funcion.
 *
 * maskAllText y blockAllMedia tapan los textos y las fotos, pero no el nombre
 * del elemento que alguien toco: esa miga lo lleva en `message` y otra vez, por
 * atributos, en `data.node` (saneo-elementos.ts).
 */

import type { makeFetchTransport, replayIntegration } from "@sentry/nextjs";
import { REDACTADO, esClaveDeUbicacion, pareceCoordenada, sinUuids } from "./saneo-coordenadas";
import { esDeInterfaz, sinNombreDeElemento } from "./saneo-elementos";
import { sanearEvento, type EventoSaneable } from "./saneo-ubicacion";
import { pareceUrl, sanearUrl, sanearUrlsIncrustadas } from "./saneo-url";

type FabricaDeTransporte = typeof makeFetchTransport;
type Transporte = ReturnType<FabricaDeTransporte>;
type OpcionesDeTransporte = Parameters<FabricaDeTransporte>[0];
type Sobre = Parameters<Transporte["send"]>[0];
type Respuesta = Awaited<ReturnType<Transporte["send"]>>;
export type OpcionesDeReplay = NonNullable<Parameters<typeof replayIntegration>[0]>;

/** Lo que sanearEventoDeReplay lee del replay_event; el resto pasa intacto. */
export interface EventoDeReplay extends EventoSaneable {
  type?: unknown;
  urls?: unknown;
}

/**
 * Niveles de objetos y listas que se recorren en un evento de grabacion (el
 * DOM anidado del snapshot). Mas hondo, el evento no se manda.
 */
const PROFUNDIDAD_MAXIMA = 1000;
const TIPOS_DE_REPLAY: ReadonlySet<unknown> = new Set(["replay_event", "replay_recording"]);
/** Primer byte de un flujo zlib (deflate con ventana de 32 KB), lo que produce el worker del SDK. */
const ZLIB = 0x78;
const SALTO_DE_LINEA = 10;
const RESPUESTA_SIN_ENVIO: Respuesta = {};

/** Los atributos que dicen con palabras que es un elemento: en una lista de personas, su nombre. */
const ATRIBUTOS_CON_NOMBRE: ReadonlySet<string | undefined> = new Set(["aria-label", "title", "alt"]);

/** Los atributos que pueden llevar el id de un mensaje, un chat o una cuenta: cualquier data-*, id, for, aria-controls... */
const ATRIBUTO_CON_ID = /^(?:data-.+|id|for|aria-(?:controls|labelledby|describedby|owns|activedescendant))$/;

/** url(...) de CSS con una ruta relativa: url(/mapa?lat=...) o url("/mapa?..."). */
const URL_DE_CSS = /url\(\s*(['"]?)(\/[^'")\s]*)\1\s*\)/gi;

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === "object" && valor !== null && !Array.isArray(valor);
}

/**
 * El texto entero es una URL o una ruta: sin espacios ni llaves (eso ya es CSS
 * o texto libre) y sin el "/*" de un comentario de CSS, que empieza con "/"
 * pero partido por & y ; perderia declaraciones como text-align:center.
 */
function esUrlSuelta(texto: string): boolean {
  return pareceUrl(texto) && !texto.startsWith("/*") && !/[\s{}]/.test(texto);
}

function sanearUrlsDeCss(texto: string): string {
  if (!/url\(/i.test(texto)) return texto;
  return texto.replace(URL_DE_CSS, (completo: string, comilla: string, ruta: string) => {
    const limpia = sanearUrl(ruta);
    return limpia === ruta ? completo : `url(${comilla}${limpia}${comilla})`;
  });
}

/**
 * Un texto de la grabacion: una URL se sanea, sola o dentro de un texto mas
 * largo; una coordenada suelta se redacta; y un atributo data-* con nombre de
 * ubicacion (data-lat) tambien. Solo data-*: en las mutaciones de estilo las
 * claves son propiedades CSS (border-radius) y no deben confundirse con un radio.
 */
function sanearTextoDeGrabacion(texto: string, clave: string | undefined): string {
  if (ATRIBUTOS_CON_NOMBRE.has(clave)) return REDACTADO;
  if (clave !== undefined && clave.startsWith("data-") && esClaveDeUbicacion(clave)) return REDACTADO;
  if (pareceCoordenada(texto)) return REDACTADO;
  const limpio = esUrlSuelta(texto) ? sanearUrl(texto) : sanearUrlsDeCss(sanearUrlsIncrustadas(texto));
  // Con la bandeja unificada, el id de un mensaje o de un chat puede ser de otra cuenta (podriaUnirCuentas).
  return clave !== undefined && ATRIBUTO_CON_ID.test(clave) ? sinUuids(limpio) : limpio;
}

function sanearValorDeGrabacion(valor: unknown, clave: string | undefined, profundidad: number): unknown {
  if (typeof valor === "string") return sanearTextoDeGrabacion(valor, clave);
  if (typeof valor !== "object" || valor === null) return valor;
  if (profundidad >= PROFUNDIDAD_MAXIMA) throw new Error("grabacion demasiado honda para revisarla");
  let cambio = false;
  if (Array.isArray(valor)) {
    const lista = valor.map((elemento: unknown) => {
      const limpio = sanearValorDeGrabacion(elemento, undefined, profundidad + 1);
      if (limpio !== elemento) cambio = true;
      return limpio;
    });
    return cambio ? lista : valor;
  }
  const nombraElemento = "category" in valor && esDeInterfaz(valor.category);
  // Object.fromEntries define propiedades propias: una clave "__proto__" no toca el prototipo.
  const entradas = Object.entries(valor).map(([nombre, contenido]): [string, unknown] => {
    const texto = nombraElemento && nombre === "message" && typeof contenido === "string" ? sinNombreDeElemento(contenido) : contenido;
    const limpio = sanearValorDeGrabacion(texto, nombre, profundidad + 1);
    if (limpio !== contenido) cambio = true;
    return [nombre, limpio];
  });
  return cambio ? Object.fromEntries(entradas) : valor;
}

/**
 * Un evento de grabacion de rrweb o de Replay, de cualquier tipo: Meta (href),
 * snapshot y mutaciones del DOM (atributos), spans de rendimiento y migas.
 * Devuelve el MISMO evento si no habia nada que quitar y null si el saneo
 * falla: para `beforeAddRecordingEvent`, null descarta el evento.
 */
export function sanearEventoDeGrabacion<T>(evento: T): T | null {
  try {
    return sanearValorDeGrabacion(evento, undefined, 0) as T;
  } catch {
    return null;
  }
}

function sanearUrls(urls: unknown): unknown {
  if (!Array.isArray(urls)) return urls;
  try {
    let cambio = false;
    const salida = urls.map((url: unknown) => {
      const limpia = typeof url === "string" ? sanearUrl(url) : url;
      if (limpia !== url) cambio = true;
      return limpia;
    });
    return cambio ? salida : urls;
  } catch {
    // Antes sin lista que con una URL sin revisar.
    return [];
  }
}

/** El replay_event: request (como cualquier evento) y la lista `urls` de paginas visitadas. */
export function sanearEventoDeReplay<T extends EventoDeReplay>(evento: T): T {
  const saneado = sanearEvento(evento);
  const urls = sanearUrls(saneado.urls);
  return urls === saneado.urls ? saneado : { ...saneado, urls };
}

/** Procesador del replay_event; los errores y transacciones ya pasan por beforeSend/beforeSendTransaction. */
export function integracionSaneoDeReplay() {
  return {
    name: "SaneoDeReplay",
    processEvent<T extends EventoDeReplay>(evento: T): T {
      return evento.type === "replay_event" ? sanearEventoDeReplay(evento) : evento;
    },
  };
}

/**
 * Las opciones de replayIntegration. maskAllText, maskAllInputs y
 * blockAllMedia, como siempre. networkDetailAllowUrls vacio: ninguna cabecera
 * ni cuerpo de peticion entra al replay. useCompression false: la grabacion
 * llega al transporte como JSON para limpiarla (ver arriba); la comprime el
 * transporte.
 */
export function opcionesDeReplay(): OpcionesDeReplay {
  return {
    maskAllText: true,
    maskAllInputs: true,
    blockAllMedia: true,
    useCompression: false,
    networkDetailAllowUrls: [],
    beforeAddRecordingEvent: sanearEventoDeGrabacion,
  };
}

function itemsDe(sobre: unknown): readonly unknown[] | undefined {
  return Array.isArray(sobre) && Array.isArray(sobre[1]) ? sobre[1] : undefined;
}

function tipoDeItem(item: unknown): unknown {
  return Array.isArray(item) && esObjeto(item[0]) ? item[0].type : undefined;
}

function esSobreDeReplay(sobre: unknown): boolean {
  return itemsDe(sobre)?.some((item) => TIPOS_DE_REPLAY.has(tipoDeItem(item))) ?? false;
}

function concatenar(trozos: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const salida = new Uint8Array(trozos.reduce((total, trozo) => total + trozo.length, 0));
  let desplazamiento = 0;
  for (const trozo of trozos) {
    salida.set(trozo, desplazamiento);
    desplazamiento += trozo.length;
  }
  return salida;
}

/** Pasa los bytes por CompressionStream o DecompressionStream ("deflate" = zlib). */
async function transformar(
  datos: Uint8Array<ArrayBuffer>,
  flujo: CompressionStream | DecompressionStream,
): Promise<Uint8Array<ArrayBuffer>> {
  const escritor = flujo.writable.getWriter();
  const escritura = escritor.write(datos).then(() => escritor.close());
  const lector = flujo.readable.getReader();
  const trozos: Uint8Array[] = [];
  const lectura = (async () => {
    for (;;) {
      const { value, done } = await lector.read();
      if (done) return;
      trozos.push(value);
    }
  })();
  await Promise.all([escritura, lectura]);
  return concatenar(trozos);
}

/** El texto `{"segment_id":N}\n[...]` de prepareRecordingData, comprimido o no. */
async function textoDeGrabacion(carga: unknown): Promise<string> {
  if (typeof carga === "string") return carga;
  if (!(carga instanceof Uint8Array)) throw new Error("grabacion de tipo desconocido");
  const salto = carga.indexOf(SALTO_DE_LINEA);
  if (salto === -1) throw new Error("grabacion sin cabecera");
  const decodificador = new TextDecoder();
  const cabecera = decodificador.decode(carga.subarray(0, salto + 1));
  const cuerpo = new Uint8Array(carga.subarray(salto + 1));
  const json = cuerpo[0] === ZLIB ? await transformar(cuerpo, new DecompressionStream("deflate")) : cuerpo;
  return cabecera + decodificador.decode(json);
}

/** Comprimida si el navegador sabe (el mismo formato zlib que el worker del SDK); si no, en texto. */
async function escribirGrabacion(cabecera: string, json: string): Promise<string | Uint8Array> {
  if (typeof CompressionStream !== "function") return cabecera + json;
  try {
    const codificador = new TextEncoder();
    const comprimido = await transformar(codificador.encode(json), new CompressionStream("deflate"));
    return concatenar([codificador.encode(cabecera), comprimido]);
  } catch {
    return cabecera + json;
  }
}

async function sanearGrabacion(carga: unknown): Promise<string | Uint8Array> {
  const texto = await textoDeGrabacion(carga);
  const salto = texto.indexOf("\n");
  if (salto === -1) throw new Error("grabacion sin cabecera");
  const eventos: unknown = JSON.parse(texto.slice(salto + 1));
  if (!Array.isArray(eventos)) throw new Error("grabacion sin lista de eventos");
  const saneados = eventos.map((evento: unknown) => {
    const limpio = sanearEventoDeGrabacion(evento);
    if (limpio === null) throw new Error("evento de grabacion sin revisar");
    return limpio;
  });
  return escribirGrabacion(texto.slice(0, salto + 1), JSON.stringify(saneados));
}

function largoEnBytes(carga: string | Uint8Array): number {
  return typeof carga === "string" ? new TextEncoder().encode(carga).length : carga.length;
}

async function sanearItem(item: unknown): Promise<unknown> {
  if (!Array.isArray(item) || !esObjeto(item[0])) return item;
  const [cabecera, carga] = item;
  if (cabecera.type === "replay_event") return esObjeto(carga) ? [cabecera, sanearEventoDeReplay(carga)] : item;
  if (cabecera.type !== "replay_recording") return item;
  const grabacion = await sanearGrabacion(carga);
  // `length` es lo que el servidor lee de la carga: tiene que ser el de la nueva.
  return [{ ...cabecera, length: largoEnBytes(grabacion) }, grabacion];
}

/**
 * El sobre de un replay con su evento y su grabacion limpios. Un sobre que no
 * es de Replay se devuelve tal cual; undefined si la grabacion no se pudo
 * leer o limpiar: ese sobre no debe salir.
 */
export async function sanearSobreDeReplay<S>(sobre: S): Promise<S | undefined> {
  const items = itemsDe(sobre);
  if (items === undefined || !esSobreDeReplay(sobre)) return sobre;
  try {
    const saneados = await Promise.all(items.map(sanearItem));
    return [(sobre as readonly unknown[])[0], saneados] as unknown as S;
  } catch {
    return undefined;
  }
}

/**
 * El transporte de navegador con el saneo de Replay. Cualquier otro sobre
 * (errores, transacciones, sesiones) se manda igual que antes, sin copiarlo.
 * Un replay que no se pudo limpiar no se manda y se cuenta como descartado.
 */
export function transporteConSaneoDeReplay(base: FabricaDeTransporte): (opciones: OpcionesDeTransporte) => Transporte {
  return (opciones) => {
    const transporte = base(opciones);
    const send = (sobre: Sobre): PromiseLike<Respuesta> => {
      if (!esSobreDeReplay(sobre)) return transporte.send(sobre);
      return sanearSobreDeReplay(sobre).then((saneado) => {
        if (saneado !== undefined) return transporte.send(saneado);
        opciones.recordDroppedEvent("before_send", "replay");
        return RESPUESTA_SIN_ENVIO;
      });
    };
    return { ...transporte, send };
  };
}
