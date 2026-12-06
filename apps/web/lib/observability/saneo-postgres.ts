/**
 * Los valores de una fila que Postgres escribe en el `details` de un error y
 * que PostgREST devuelve tal cual. Funciones puras: no mutan lo que reciben y
 * devuelven el MISMO valor si no habia nada que quitar.
 *
 * Donde los pone Postgres (mensajes en ingles, como los sirve Supabase):
 * - "Key (fcm_token)=(valor) already exists." (23505), "... is not present in
 *   table "t"." y "... is still referenced from table "t"." (23503), "... is
 *   duplicated." (CREATE UNIQUE INDEX) y las dos llaves de una exclusion (23P01).
 * - "Failing row contains (...)" (23502 not-null, 23514 check), con las
 *   columnas delante si la tabla tiene grants por columna, y "Partition key of
 *   the failing row contains (...)".
 *
 * Con RLS activo Postgres no escribe esos valores (deja "Key is not present in
 * table ..." o ningun details), pero la llave de servicio no pasa por RLS.
 *
 * Se conserva lo que sirve para diagnosticar: la columna, la tabla y la frase.
 * El nombre del constraint va en el mensaje, que esto no toca. El valor NO va
 * escapado (puede traer parentesis, comillas o la propia frase de cierre), asi
 * que todo lo que sigue al primer "=(" se redacta hasta el final del texto, y
 * de la cola solo se conserva una frase conocida.
 */

import { REDACTADO } from "./saneo-coordenadas";

/** La fila entera, hasta el final del texto: el valor de la primera columna ya es dato. */
const FILA_QUE_FALLA = /failing row contains/i;
/** Donde empiezan los valores de una llave: "(col)=(" o "(col) = (". */
const ABRE_VALORES = /\)\s*=\s*\(/;
/**
 * Lo que Postgres escribe tras los valores, anclado al final: con un valor que
 * imita la frase, la cola real es la ultima. Una exclusion o una particion
 * acaban en ")." y se quedan con el punto; una cola desconocida, con nada.
 */
const COLAS: readonly RegExp[] = [
  /\)( already exists\.| is duplicated\.)\s*$/,
  /\)( is (?:not present in|still referenced from) table "[^"]*"\.)\s*$/,
  /\)(\.)\s*$/,
];

/** Mas hondo que esto no se recorre: se redacta entero (y un ciclo termina). */
const PROFUNDIDAD_MAXIMA = 64;

function colaDe(resto: string): string {
  for (const cola of COLAS) {
    const encontrada = cola.exec(resto);
    if (encontrada) return encontrada[1] ?? "";
  }
  return "";
}

/**
 * "Key (col)=(valor) already exists." -> "Key (col)=([redactado]) already exists."
 * Sin `conCola` no queda nada tras el valor: para un texto que no acaba donde
 * acaba el mensaje de Postgres.
 */
function redactarLlave(texto: string, conCola: boolean): string {
  const valores = ABRE_VALORES.exec(texto);
  if (!valores) return texto;
  const inicio = valores.index + valores[0].length;
  const cola = conCola ? colaDe(texto.slice(inicio)) : "";
  return `${texto.slice(0, inicio)}${REDACTADO})${cola}`;
}

/**
 * Un `details` o un `hint`: sin el valor de ninguna llave y sin la fila que
 * fallo. Lo que no lleva valores de fila sale igual.
 */
export function redactarValoresDeFila(texto: string): string {
  const fila = FILA_QUE_FALLA.exec(texto);
  if (!fila) return redactarLlave(texto, true);
  // La frase pudo caer dentro de un valor: lo de antes ya no acaba en la cola
  // real, y una cola imitada ("... table "<valor>".") dejaria pasar un trozo.
  return `${redactarLlave(texto.slice(0, fila.index), false)}${fila[0]} (${REDACTADO}).`;
}

function redactarLista(lista: readonly unknown[], profundidad: number): unknown {
  let cambio = false;
  const salida = lista.map((elemento) => {
    const limpio = redactar(elemento, profundidad + 1);
    if (limpio !== elemento) cambio = true;
    return limpio;
  });
  return cambio ? salida : lista;
}

/** Object.fromEntries define propiedades propias: una clave "__proto__" no toca el prototipo. */
function redactarObjeto(objeto: Record<string, unknown>, profundidad: number): Record<string, unknown> {
  let cambio = false;
  const salida = Object.entries(objeto).map(([clave, valor]): [string, unknown] => {
    const limpio = redactar(valor, profundidad + 1);
    if (limpio !== valor) cambio = true;
    return [clave, limpio];
  });
  return cambio ? Object.fromEntries(salida) : objeto;
}

function redactar(valor: unknown, profundidad: number): unknown {
  if (typeof valor === "string") return redactarValoresDeFila(valor);
  if (typeof valor !== "object" || valor === null) return valor;
  if (profundidad >= PROFUNDIDAD_MAXIMA) return REDACTADO;
  if (Array.isArray(valor)) return redactarLista(valor, profundidad);
  return redactarObjeto(valor as Record<string, unknown>, profundidad);
}

/**
 * Cada texto, a cualquier profundidad, pasa por redactarValoresDeFila: el
 * `extra` de un evento, donde el SDK copia entero el error de supabase-js.
 */
export function redactarDatosDeFila(valor: unknown): unknown {
  return redactar(valor, 0);
}
