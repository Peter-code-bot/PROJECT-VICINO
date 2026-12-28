/**
 * El texto libre que acompana a un error (`extra`, y el details y el hint de
 * Supabase): lo que escribio una API, Postgres o quien lo reporto. Se queda lo que
 * sirve para diagnosticar (codigos, ids, medidas, la frase) y sale lo que es de una
 * persona o abre una puerta: correos, telefonos, llaves y lo que quite saneo-url.ts
 * de una direccion. Lo de ubicacion y los valores de fila salen antes
 * (saneo-ubicacion.ts). Funciones puras: devuelven el MISMO valor si no habia
 * nada que quitar.
 */
import { REDACTADO, sinUuids } from "./saneo-coordenadas";
import { sinOrdenesDeUpstash } from "./saneo-upstash";
import { ocultarHexadecimalLargo, pareceUrl, sanearUrl, sanearUrlsIncrustadas } from "./saneo-url";

/** Claves con lo que la persona escribio o la identifica. Clave entera, sin guiones ni mayusculas. */
const CLAVES_DE_PERSONA: ReadonlySet<string> = new Set([
  "nombre", "nombres", "apellido", "apellidos", "nombrecompleto", "firstname", "lastname", "fullname", "displayname", "username",
  "correo", "email", "mail", "telefono", "phone", "phonenumber", "celular", "whatsapp",
  "direccion", "address", "calle",
  "texto", "text", "contenido", "content", "descripcion", "comentario", "bio", "busqueda",
]);
/** Claves con una llave: access_token, appSecret, password, cookies... Un numero o un si/no no lo es. */
const CLAVE_DE_LLAVE = /(?:^|_)(?:token|secret|password|contrasena|authorization|cookies?|api_?key)$/;

/** Los topes de repeticion son para que un texto enorme no frene a quien reporta. */
const CORREO = /[\w.+-]{1,64}(?:@|%40)[a-z\d-]{1,63}(?:\.[a-z\d-]{1,63}){1,8}/gi;
/**
 * Un telefono de Mexico, con o sin +52 o 521, escrito como sea (2225550100,
 * 222 555 0100, (55)55550100), o el de otro pais si lleva su +. Pegado a letras,
 * a mas digitos o a un guion es otra cosa: un id, una fecha.
 */
const TELEFONO =
  /(^|[^\w.+-])((?:\+?52[ .-]?(?:1[ .-]?)?)?(?:\(?\d{3}\)?[ .-]?\d{3}|\(?\d{2}\)?[ .-]?\d{4})[ .-]?\d{2}[ .-]?\d{2}|\+\d[\d ().-]{6,18}\d)(?![\w-])/g;
/** Llaves por su forma: un JWT, un Bearer, y las de Meta, Stripe y Supabase. */
const LLAVES: readonly RegExp[] = [
  /\bbearer\s+[^\s"',;]{8,}/gi,
  /(^|[^\w-])eyJ[\w-]+(?:\.[\w-]*)+/g,
  /(^|[^\w-])EAA[a-z\d]{20,}/gi,
  /(^|[^\w-])(?:[srp]k_(?:live|test)|whsec|sb_secret)_\w+/g,
];

/** Lo que va delante de la coincidencia no es de ella: se queda. */
const tacharTras = (_: string, antes: unknown): string => `${typeof antes === "string" ? antes : ""}${REDACTADO}`;

/** Un texto libre sin correos, telefonos, llaves ni lo que una direccion no debe llevar. */
export function sanearTextoDeError(texto: string): string {
  const sinOrdenes = sinOrdenesDeUpstash(texto);
  const base = typeof sinOrdenes === "string" ? sinOrdenes : texto;
  const direcciones = sanearUrlsIncrustadas(pareceUrl(base) ? sanearUrl(base) : base);
  const sinLlaves = LLAVES.reduce((limpio, llave) => limpio.replace(llave, tacharTras), direcciones);
  return sinUuids(ocultarHexadecimalLargo(sinLlaves.replace(CORREO, REDACTADO).replace(TELEFONO, tacharTras)));
}

function saleEntera(clave: string, valor: unknown): boolean {
  if (valor === null || valor === undefined || valor === "" || typeof valor === "boolean") return false;
  const conGuiones = clave.replace(/([a-z\d])([A-Z])/g, "$1_$2").toLowerCase().replace(/[^a-z\d]+/g, "_");
  if (typeof valor !== "number" && CLAVE_DE_LLAVE.test(conGuiones)) return true;
  return typeof valor !== "object" && CLAVES_DE_PERSONA.has(conGuiones.replace(/_/g, ""));
}

/** `extra` a cualquier profundidad. Recibe lo que ya paso por redactarCoordenadas, que acota lo hondo. */
export function sanearExtra(valor: unknown): unknown {
  if (typeof valor === "string") return sanearTextoDeError(valor);
  if (typeof valor !== "object" || valor === null) return valor;
  let cambio = false;
  const revisar = (original: unknown, clave?: string): unknown => {
    const limpio = clave !== undefined && saleEntera(clave, original) ? REDACTADO : sanearExtra(original);
    if (limpio !== original) cambio = true;
    return limpio;
  };
  if (Array.isArray(valor)) {
    const lista = valor.map((elemento: unknown) => revisar(elemento));
    return cambio ? lista : valor;
  }
  // Object.fromEntries define propiedades propias: una clave "__proto__" no toca el prototipo.
  const entradas = Object.entries(valor).map(([clave, dato]): [string, unknown] => [clave, revisar(dato, clave)]);
  return cambio ? Object.fromEntries(entradas) : valor;
}
