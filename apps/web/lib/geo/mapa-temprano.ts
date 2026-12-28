import type { MapPreviewInput } from "./map-preview-cache";

/**
 * El mapa del inicio se pide con la pagina, no cuando la app termina de arrancar.
 *
 * Es lo mas grande de la primera pantalla y lo ultimo en llegar: la peticion
 * esperaba a que bajara y arrancara todo el codigo. El guion de aqui viaja dentro
 * del HTML, junto al hueco del mapa, y hace ese mismo POST en cuanto el navegador
 * lo lee. Cuando la app arranca, map-preview-cache toma esa imagen en vez de pedir
 * otra: sigue siendo una sola peticion por visita.
 *
 * Pide el mapa ligero, en WebP: unos 80 a 100 KB, en vez de los 450 a 850 del PNG. Por eso
 * se adelanta tambien con «3g»: medido con «Slow 4G» y una imagen de 175 KB, el mapa se
 * vio a los 9.4 s en vez de 16.6, y el codigo termino de llegar 0.9 s despues (28-dic-2026,
 * 3 cargas de cada una). Con «2g», o si la persona pidio ahorrar datos, no se adelanta:
 * ahi si le quitaria red al codigo.
 *
 * Safari no dice como es la red. Ahi se mira lo que tardo en empezar a llegar esta misma
 * pagina, que es una ida y vuelta mas lo que tarda el servidor, con la misma raya que usan
 * los navegadores que si lo dicen: desde 1,400 ms es «2g». Si el lento fue el servidor el
 * mapa llega cuando la app arranca, que es el error barato.
 *
 * Solo corre al cargar la pagina entera. Al volver al inicio desde otra pantalla
 * React no ejecuta guiones, y la cache pide como siempre.
 */
export interface MapaTemprano {
  /** El cuerpo exacto del POST. La cache solo toma la imagen si iba a pedir lo mismo. */
  cuerpo: string;
  /** URL local de la imagen, ya comprobada. Quien la toma se encarga de soltarla. */
  url: Promise<string>;
  cortar: () => void;
  /** Corta, suelta la imagen y deja el hueco del mapa como lo mando el servidor. */
  descartar: () => void;
}

declare global {
  interface Window {
    /** null: la app ya la tomo o la descarto, y desde ahi el mapa lo pinta React. */
    vicinoMapa?: MapaTemprano | null;
  }
}

/** Desde aqui la red cuenta como lenta cuando el navegador no dice como es. */
const RESPUESTA_LENTA_MS = 1400;

/**
 * Va como texto porque corre antes que el codigo de la app: no puede importar nada.
 * Las comprobaciones de la respuesta son las mismas que hace map-preview-cache.
 */
const GUION = `(function (centro, guion) {
  try {
    var red = navigator.connection || {};
    if (red.saveData || /2g/.test(red.effectiveType)) return;
    if (!red.effectiveType) {
      var carga = performance.getEntriesByType("navigation")[0] || performance.timing;
      if (carga && carga.responseStart - carga.requestStart > ${RESPUESTA_LENTA_MS}) return;
    }
    var w = window, imagen = guion.previousElementSibling.querySelector("img"), espera = imagen.nextElementSibling;
    var tema = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
    var cuerpo = '{"center":' + centro + ',"theme":"' + tema + '"}', corte = new AbortController();
    var pintar = function (url) {
      if (url) imagen.src = url; else imagen.removeAttribute("src");
      imagen.hidden = !url; espera.hidden = !!url;
    };
    var url = fetch("/api/map-preview", {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "image/webp,image/png" }, body: cuerpo,
      cache: "no-store", priority: "low", signal: corte.signal
    }).then(function (r) {
      if (!r.ok || !/^image[/](webp|png)/.test(r.headers.get("content-type") || "")) throw new Error("Preview unavailable");
      return r.blob();
    }).then(function (b) {
      if (!b.size || b.size > 2097152 || corte.signal.aborted) throw new Error("Preview unavailable");
      return URL.createObjectURL(b);
    });
    var nada = function () {}, cortar = function () { corte.abort(); };
    var mapa = w.vicinoMapa = { cuerpo: cuerpo, url: url, cortar: cortar, descartar: function () {
      cortar(); pintar(""); url.then(function (lista) { URL.revokeObjectURL(lista); }, nada);
    } };
    url.then(function (lista) { if (w.vicinoMapa === mapa) pintar(lista); }, nada);
  } catch (e) {}
})`;

/** El guion para este centro. Va justo despues del enlace que contiene la imagen y su hueco. */
export function guionMapaTemprano(center: MapPreviewInput["center"]): string {
  // Solo numeros o null: no hay texto de nadie dentro del guion.
  return `${GUION}('${JSON.stringify(center)}', document.currentScript)`;
}

/**
 * La imagen que la pagina ya pidio, si es la que se iba a pedir. Se entrega una vez.
 * Si la peticion fallo, la promesa falla igual que habria fallado la de siempre.
 */
export function tomarMapaTemprano(cuerpo: string, corte: AbortSignal): Promise<string> | null {
  const temprano = typeof window === "undefined" ? null : window.vicinoMapa;
  if (!temprano) return null;
  window.vicinoMapa = null;
  if (temprano.cuerpo !== cuerpo) {
    temprano.descartar();
    return null;
  }
  corte.addEventListener("abort", temprano.cortar, { once: true });
  return temprano.url;
}
