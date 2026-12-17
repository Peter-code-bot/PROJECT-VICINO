/**
 * Tope de capas de vidrio por pantalla (spec Liquid Glass de Javier,
 * 22-nov-2026): como mucho TRES elementos con backdrop-filter visibles a la
 * vez, para que el WebView de un Android de gama media siga a 60 FPS. Cada
 * backdrop-filter obliga al navegador a re-componer lo que hay detras en cada
 * fotograma de scroll.
 *
 * Esto CUENTA; no corrige. Lo usan las pruebas (con cajas armadas a mano) y
 * la revision visual en el navegador (medirCapasDeVidrio sobre la pagina
 * real). El vidrio que va sobre fondo liso no cuenta porque no desenfoca:
 * lleva .vidrio-plano (globals.css, LIQUID GLASS).
 */

export const TOPE_CAPAS_VIDRIO = 3;

/** Lo que hace falta saber de un elemento para decidir si es una capa visible. */
export interface CajaDeVidrio {
  /** Valor calculado de backdrop-filter (o -webkit-backdrop-filter). */
  filtro: string;
  /** Valor calculado de visibility. */
  visibilidad: string;
  /** Valor calculado de display. */
  display: string;
  /** Opacidad calculada del propio elemento. */
  opacidad: number;
  caja: { top: number; left: number; width: number; height: number };
}

export interface Ventana {
  ancho: number;
  alto: number;
}

/** Si un elemento cuenta como capa: desenfoca, se ve y cae dentro de la ventana. */
export function esCapaDeVidrio(elemento: CajaDeVidrio, ventana: Ventana): boolean {
  const filtro = elemento.filtro.trim();
  if (filtro === "" || filtro === "none") return false;
  if (elemento.display === "none" || elemento.visibilidad !== "visible") return false;
  if (!(elemento.opacidad > 0)) return false;
  const { top, left, width, height } = elemento.caja;
  if (!(width > 0) || !(height > 0)) return false;
  return top < ventana.alto && left < ventana.ancho && top + height > 0 && left + width > 0;
}

export function capasDeVidrioVisibles(elementos: readonly CajaDeVidrio[], ventana: Ventana): number {
  return elementos.reduce((total, elemento) => (esCapaDeVidrio(elemento, ventana) ? total + 1 : total), 0);
}

/**
 * Mide la pagina real (solo navegador). Devuelve el total y los elementos,
 * para poder senalar cual sobra. Se usa en la revision visual del Preview.
 */
export function medirCapasDeVidrio(documento: Document): { total: number; elementos: Element[] } {
  const vista = documento.defaultView;
  if (!vista) return { total: 0, elementos: [] };
  const ventana = { ancho: vista.innerWidth, alto: vista.innerHeight };
  const elementos = Array.from(documento.querySelectorAll("body *")).filter((nodo) => {
    const estilo = vista.getComputedStyle(nodo);
    const filtro = estilo.backdropFilter || estilo.getPropertyValue("-webkit-backdrop-filter");
    const rect = nodo.getBoundingClientRect();
    return esCapaDeVidrio(
      {
        filtro,
        visibilidad: estilo.visibility,
        display: estilo.display,
        opacidad: Number.parseFloat(estilo.opacity),
        caja: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
      },
      ventana,
    );
  });
  return { total: elementos.length, elementos };
}
