import "server-only";

/**
 * Las llaves de las cuentas que conecta un vendedor se cifran aqui antes de ir a la
 * base, con una clave maestra que la base no tiene: quien copie sus tablas no puede
 * usar ninguna.
 *
 *   v1.<numero de clave maestra>.<nonce>.<sello>.<texto>, en base64url
 *
 * Para cambiar de clave maestra conviven dos: REDES_LLAVE_MAESTRA_ACTIVA dice con cual
 * se cifra, y cada texto dice con cual se abre. La nueva se despliega primero y se activa
 * en otro despliegue: el anterior sigue vivo un rato y tiene que abrir lo que cifre el nuevo.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

type Entorno = Record<string, string | undefined>;

export const REDES_CON_LLAVE = ["instagram", "messenger", "whatsapp"] as const;
export type RedConLlave = (typeof REDES_CON_LLAVE)[number];

/** Entra en el cifrado: la llave copiada a otra fila, otra tienda u otra red no abre. */
export interface LugarDeLlave {
  fila: string;
  tienda: string;
  red: RedConLlave;
}

const OCULTA = "[llave]";

/** Una llave en memoria. Donde se imprima o se registre dice [llave]: solo revelar() da su valor. */
export class Llave {
  /** Una propiedad de verdad: structuredClone, {...llave} y console.dir no llaman a los metodos, copian o enseñan esto. */
  readonly etiqueta: string = OCULTA;
  readonly #valor: string;

  constructor(valor: string) {
    if (typeof valor !== "string" || valor === "") throw new TypeError("La llave viene vacía.");
    this.#valor = valor;
  }

  revelar(): string {
    return this.#valor;
  }

  toString(): string {
    return OCULTA;
  }

  toJSON(): string {
    return OCULTA;
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return OCULTA;
  }
}

/** Falta una clave maestra o el App Secret, o esta mal pegado. La llave guardada puede estar bien: no es motivo para tirarla. */
export class CofreSinConfigurar extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = "CofreSinConfigurar";
  }
}

/**
 * Lo demas que falla al abrir. No dice que fue: el motivo solo le sirve a quien anda probando textos.
 * No basta para tirar la llave ni para pedir que la conecten otra vez: antes, tieneSuClave().
 */
export class LlaveQueNoAbre extends Error {
  constructor() {
    super("La llave guardada no abre.");
    this.name = "LlaveQueNoAbre";
  }
}

const VERSION = "v1";
const ALGORITMO = "aes-256-gcm";
const BYTES_DE_CLAVE = 32;
const BYTES_DE_NONCE = 12;
/** Hay que decirselo a node:crypto: si no, al abrir acepta un sello de 4 bytes, que se puede adivinar. */
const SELLO = { authTagLength: 16 };

/** Sin ceros delante: con ellos, 1 y 01 serian la misma clave con dos nombres. */
const RE_NUMERO = /^(0|[1-9][0-9]{0,3})$/;
/** La misma forma que exige la base, con el numero como arriba. */
const RE_CIFRADA = /^v1\.(0|[1-9][0-9]{0,3})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]+)$/;

/** null si no esta puesta. Mal pegada lanza, y el error nunca lleva lo que se pego. */
function claveMaestra(numero: string, env: Entorno): Buffer | null {
  const variable = `REDES_LLAVE_MAESTRA_${numero}`;
  const pegada = env[variable]?.trim();
  if (!pegada) return null;
  const clave = Buffer.from(pegada, "base64");
  // Buffer.from se salta lo que no entiende: es base64 si al volver a escribirla sale igual.
  if (clave.toString("base64") !== pegada) throw new CofreSinConfigurar(`${variable} no es base64.`);
  if (clave.length !== BYTES_DE_CLAVE) throw new CofreSinConfigurar(`${variable} no mide ${BYTES_DE_CLAVE} bytes.`);
  if (clave.every((byte) => byte === clave[0])) throw new CofreSinConfigurar(`${variable} tiene todos sus bytes iguales.`);
  return clave;
}

function numeroActivo(env: Entorno): string {
  const numero = env.REDES_LLAVE_MAESTRA_ACTIVA?.trim();
  if (!numero) throw new CofreSinConfigurar("Falta REDES_LLAVE_MAESTRA_ACTIVA.");
  // Sin repetirlo en el error: por descuido, aqui se puede haber pegado la clave entera.
  if (!RE_NUMERO.test(numero)) throw new CofreSinConfigurar("REDES_LLAVE_MAESTRA_ACTIVA no es un número de una a cuatro cifras sin ceros delante.");
  return numero;
}

function claveActiva(env: Entorno): { numero: string; clave: Buffer } {
  const numero = numeroActivo(env);
  const clave = claveMaestra(numero, env);
  if (!clave) throw new CofreSinConfigurar(`Falta REDES_LLAVE_MAESTRA_${numero}.`);
  return { numero, clave };
}

/** Si hay con que cifrar. Se mira antes de pedir una llave: sin esto no habria donde guardarla. */
export function sePuedeCifrar(env: Entorno = process.env): boolean {
  try {
    claveActiva(env);
    return true;
  } catch {
    return false;
  }
}

/** Un lugar a medias es un fallo de quien llama. Si solo diera «no abre», pareceria que la llave esta mal. */
function comprobarLugar({ fila, tienda, red }: LugarDeLlave): void {
  const completo = [fila, tienda].every((id) => typeof id === "string" && id !== "") && REDES_CON_LLAVE.includes(red);
  if (!completo) throw new TypeError("Falta la fila, la tienda o la red de la llave, o alguna no es válida.");
}

/** En JSON, y no unidos con un separador, porque asi dos lugares distintos nunca se escriben igual. */
const datosLigados = (numero: string, { fila, tienda, red }: LugarDeLlave): Buffer =>
  Buffer.from(JSON.stringify([VERSION, numero, fila, tienda, red]), "utf8");

interface Partes {
  numero: string;
  nonce: Buffer;
  sello: Buffer;
  texto: Buffer;
}

const unir = ({ numero, nonce, sello, texto }: Partes): string =>
  [VERSION, numero, ...[nonce, sello, texto].map((bytes) => bytes.toString("base64url"))].join(".");

function separar(cifrada: string): Partes | null {
  const trozos = RE_CIFRADA.exec(cifrada);
  if (!trozos) return null;
  const [, numero = "", nonce = "", sello = "", texto = ""] = trozos;
  const partes = {
    numero,
    nonce: Buffer.from(nonce, "base64url"),
    sello: Buffer.from(sello, "base64url"),
    texto: Buffer.from(texto, "base64url"),
  };
  // Al ultimo caracter le pueden sobrar bits, que al leer se ignoran: sin esto abriria un texto alterado.
  return unir(partes) === cifrada ? partes : null;
}

function descifrar(cifrada: string, lugar: LugarDeLlave, env: Entorno): string | null {
  const partes = separar(cifrada);
  if (!partes) return null;
  const clave = claveMaestra(partes.numero, env);
  if (!clave) {
    // Si tampoco hay una activa util, lo que falla es la configuracion y no esta llave: eso lanza aqui.
    claveActiva(env);
    return null;
  }
  const descifrador = createDecipheriv(ALGORITMO, clave, partes.nonce, SELLO);
  descifrador.setAAD(datosLigados(partes.numero, lugar));
  descifrador.setAuthTag(partes.sello);
  try {
    return Buffer.concat([descifrador.update(partes.texto), descifrador.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** Con la clave maestra activa. */
export function cifrarLlave(llave: Llave, lugar: LugarDeLlave, env: Entorno = process.env): string {
  comprobarLugar(lugar);
  const { numero, clave } = claveActiva(env);
  const nonce = randomBytes(BYTES_DE_NONCE);
  const cifrador = createCipheriv(ALGORITMO, clave, nonce, SELLO);
  cifrador.setAAD(datosLigados(numero, lugar));
  const texto = Buffer.concat([cifrador.update(llave.revelar(), "utf8"), cifrador.final()]);
  return unir({ numero, nonce, sello: cifrador.getAuthTag(), texto });
}

/**
 * Lanza CofreSinConfigurar si la configuracion no sirve, y LlaveQueNoAbre en todo lo demas:
 * tambien si solo falta la clave de este texto.
 */
export function abrirLlave(cifrada: string, lugar: LugarDeLlave, env: Entorno = process.env): Llave {
  comprobarLugar(lugar);
  const valor = descifrar(cifrada, lugar, env);
  if (valor === null) throw new LlaveQueNoAbre();
  return new Llave(valor);
}

/** La misma llave, ya con la clave maestra activa. */
export function recifrarLlave(cifrada: string, lugar: LugarDeLlave, env: Entorno = process.env): string {
  const llave = abrirLlave(cifrada, lugar, env);
  const activa = claveActiva(env);
  const suya = separar(cifrada)?.numero;
  // La de siempre pegada con el numero nuevo: pareceria que ya se cambio de clave.
  if (suya && suya !== activa.numero && claveMaestra(suya, env)?.equals(activa.clave)) {
    throw new CofreSinConfigurar(`REDES_LLAVE_MAESTRA_${activa.numero} es la misma clave que REDES_LLAVE_MAESTRA_${suya}.`);
  }
  return cifrarLlave(llave, lugar, env);
}

/**
 * Si la clave maestra de este texto esta puesta en este despliegue. Donde falta, que no abra no
 * quiere decir que la llave este mal: quiza la cifro otro despliegue que ya tiene la nueva.
 * No nota si a ese numero se le pego otra clave: un numero ya usado no cambia nunca de valor.
 */
export function tieneSuClave(cifrada: string, env: Entorno = process.env): boolean {
  const partes = separar(cifrada);
  return partes !== null && claveMaestra(partes.numero, env) !== null;
}

/** Solo mira el numero que lleva escrito: no dice si abre. */
export function usaLaClaveActiva(cifrada: string, env: Entorno = process.env): boolean {
  return separar(cifrada)?.numero === numeroActivo(env);
}

/** Un pase de un solo uso, de 256 bits. Lo que se guarda es su huella. */
export function generarPase(): string {
  return randomBytes(32).toString("base64url");
}

export function huellaDePase(pase: string): string {
  return createHash("sha256").update(pase, "utf8").digest("hex");
}

export function paseCoincide(pase: string | null | undefined, huella: string | null | undefined): boolean {
  // Sin el typeof, una lista que venga de la direccion lanzaria. Y vacio no es un pase, aunque tambien tenga huella.
  if (typeof pase !== "string" || typeof huella !== "string" || pase === "") return false;
  const suya = Buffer.from(huellaDePase(pase));
  const guardada = Buffer.from(huella);
  return suya.length === guardada.length && timingSafeEqual(suya, guardada);
}

/** El appsecret_proof de Meta: demuestra que quien usa la llave es la app, y no alguien que la copio. */
export function pruebaDelAppSecret(llave: Llave, appSecret: string | undefined): string {
  const secreto = appSecret?.trim();
  if (!secreto) throw new CofreSinConfigurar("Falta el App Secret.");
  return createHmac("sha256", secreto).update(llave.revelar(), "utf8").digest("hex");
}
