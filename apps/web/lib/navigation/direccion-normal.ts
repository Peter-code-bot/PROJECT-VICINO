/**
 * Una direccion con letras codificadas (/termino%73) es la misma sin codificar
 * (/terminos), pero la pagina solo existe con su nombre de siempre: proxy.ts manda ahi.
 *
 * Modulo puro: lo importan proxy.ts y lib/pagina-con-limite.ts.
 */

/**
 * Letras, digitos y `-._~` codificados (%65) son el mismo caracter
 * (RFC 3986, 6.2.2.2). Una barra codificada (%2F) no se toca: no separa
 * segmentos, es otra ruta.
 */
export function sinEscapesDeMas(ruta: string): string {
  if (!ruta.includes("%")) return ruta;
  return ruta.replace(/%([\da-f]{2})/gi, (escape: string, hex: string) => {
    const caracter = String.fromCharCode(Number.parseInt(hex, 16));
    return /[\w.~-]/.test(caracter) ? caracter : escape;
  });
}

/** Lo que no es una pagina: sus direcciones las pide un programa, y se contestan como llegaron. */
const NO_ES_PAGINA = /^\/(?:api|_next|auth)(?:\/|$)/i;

/**
 * La direccion de siempre de `ruta`, o null si ya lo es o no se toca.
 *
 * No da vueltas: lo que devuelve ya no tiene nada que decodificar (%2573 se queda igual). Y no
 * sale del sitio: con dos barras juntas, el navegador leeria lo que sigue como otro dominio.
 */
export function direccionNormal(ruta: string): string | null {
  const normal = sinEscapesDeMas(ruta);
  const malEscrita = /%(?![\da-f]{2})/i.test(ruta);
  if (normal === ruta || malEscrita || /\/\/|\\/.test(normal) || NO_ES_PAGINA.test(normal)) return null;
  return normal;
}
