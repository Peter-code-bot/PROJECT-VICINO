/**
 * Contra que se puede correr la prueba de carga: nunca contra produccion.
 *
 * Dos cierres, y los dos se niegan si hay duda:
 *   1. La direccion, antes de mandar nada: ni vicinomarket.com ni lo que cuelga de el.
 *   2. El proyecto de Supabase que usa ese sitio, leido de su portada. Una vista previa o la
 *      direccion de Vercel tienen otro nombre y pueden usar la base de produccion.
 *
 * Sin `URL` ni nada de Node: lo importa k6, que no los trae.
 */

/** El mismo que PROD_REF en scripts/staging/lib.mjs (lo compara la prueba). */
export const PROYECTO_DE_PRODUCCION = "oxxdkwywprkfghhbnoto";
const DOMINIO = "vicinomarket.com";
const LOCAL = /^(?:localhost|127\.0\.0\.1)$/;

/** El origen al que se le va a pegar, o un error que dice por que no. */
export function origenPermitido(valor) {
  const texto = String(valor || "").trim();
  if (!texto) throw new Error("Falta BASE. Ejemplo: k6 run -e BASE=http://localhost:3100 scripts/carga/paginas-publicas.js");
  const partes = /^(https?):\/\/([a-z0-9.-]+)(:\d{1,5})?\/?$/i.exec(texto);
  if (!partes) throw new Error("BASE es solo el origen, sin ruta ni usuario. Ejemplo: http://localhost:3100");
  const esquema = partes[1].toLowerCase();
  const nombre = partes[2].toLowerCase().replace(/\.+$/, "");
  if (nombre === DOMINIO || nombre.endsWith(`.${DOMINIO}`)) {
    throw new Error(`No se corre contra ${DOMINIO}: es produccion.`);
  }
  if (esquema === "http" && !LOCAL.test(nombre)) throw new Error("Fuera de tu maquina, BASE va con https.");
  return `${esquema}://${nombre}${partes[3] || ""}`;
}

/** Lee en la portada con que base trabaja ese sitio. Lanza si es la de produccion o si no se puede saber. */
export function comprobarProyecto(html) {
  const texto = String(html || "");
  if (texto.includes(PROYECTO_DE_PRODUCCION)) throw new Error("Ese sitio usa el proyecto de produccion. No se corre.");
  // El <link rel="preconnect"> del layout raiz sale de NEXT_PUBLIC_SUPABASE_URL.
  const enlaces = (texto.match(/<link\b[^>]*>/gi) || []).filter((etiqueta) => /\brel="preconnect"/i.test(etiqueta));
  const base = enlaces
    .map((etiqueta) => /\bhref="(https:\/\/[a-z0-9]{20}\.supabase\.co|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?)"/i.exec(etiqueta))
    .find(Boolean);
  if (!base) throw new Error("La portada no dice con que proyecto de Supabase trabaja. Sin saberlo, no se corre.");
  return base[1];
}

/** A donde manda una redireccion si se queda en el mismo sitio; si no, null y no se sigue. */
export function mismaCasa(origen, destino) {
  const texto = String(destino || "");
  if (/^\/(?![/\\])/.test(texto)) return origen + texto;
  if (texto === origen || texto.startsWith(`${origen}/`)) return texto;
  return null;
}
