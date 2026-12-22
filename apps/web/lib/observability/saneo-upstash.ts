/**
 * Las ordenes que @upstash/redis 1.38 pega a su error: «<motivo>, command was:
 * [["evalsha",...],["zincrby",...]]» (nodejs.js, HttpClient.request). Es la
 * peticion entera, y el cliente junta en una lo que se pide en el mismo
 * instante: ahi van el correo, la IP o el id de cada cubeta del freno, tambien
 * los de otra persona. Se conserva el motivo; lo demas cierra el mensaje.
 */
const ORDENES = ", command was:";

/** Un texto o un Error sin esas ordenes (el Error sale como texto); el MISMO valor si no las trae. */
export function sinOrdenesDeUpstash<T>(valor: T): T | string {
  const texto: unknown = valor instanceof Error ? String(valor) : valor;
  if (typeof texto !== "string") return valor;
  const desde = texto.indexOf(ORDENES);
  return desde === -1 ? valor : texto.slice(0, desde);
}
