/**
 * Cuentas que existen, se conservan y siguen funcionando, pero NO son usuarios
 * reales: no cuentan en las metricas del panel de admin.
 *
 * Desde el 6-dic-2026 el panel usa el mismo criterio que toda metrica para
 * terceros: la tabla public.cuentas_internas (migracion 20261102120000), con
 * su tipo (sintetica, equipo o prueba). Antes tenia su propia lista (tres
 * dominios de correo y tres UUID) que dejaba dentro las cuentas personales del
 * equipo, y por eso el panel y las metricas daban cifras distintas.
 *
 * Los dominios de prueba ya no sacan a nadie: sirven de alarma. Una cuenta
 * nueva con uno de esos correos que nadie marco en cuentas_internas cuenta como
 * real, igual que en las metricas, y el panel lo avisa para que se marque.
 *
 * Para sacar otra cuenta de las metricas se agrega a cuentas_internas (ver el
 * encabezado de esa migracion), no a este archivo. No se borra, no se oculta y
 * no se toca ninguna fila: solo se deja de contar.
 */

export const DOMINIOS_DE_PRUEBA: readonly string[] = [
  "mock-appstore.vicino.mx",
  "demo.vicino.mx",
  "example.com",
];

/** Los tipos que admite el CHECK de cuentas_internas.tipo. */
export type TipoCuentaInterna = "sintetica" | "equipo" | "prueba";

const ETIQUETA_TIPO: Readonly<Record<TipoCuentaInterna, string>> = {
  sintetica: "Cuenta de demostración",
  equipo: "Cuenta del equipo",
  prueba: "Cuenta de prueba",
};

/**
 * Etiqueta para la lista de usuarios. Un tipo que no conoce (si el CHECK
 * cambia) cae en una etiqueta generica en vez de romper la pagina.
 */
export function etiquetaCuentaInterna(tipo: string): string {
  return Object.hasOwn(ETIQUETA_TIPO, tipo) ? ETIQUETA_TIPO[tipo as TipoCuentaInterna] : "Cuenta interna";
}

/** Dominio del correo en minusculas, o null si no parece un correo. */
export function dominioDeCorreo(correo: unknown): string | null {
  if (typeof correo !== "string") return null;
  const limpio = correo.trim().toLowerCase();
  const arroba = limpio.lastIndexOf("@");
  if (arroba <= 0 || arroba === limpio.length - 1) return null;
  return limpio.slice(arroba + 1);
}

export function esDominioDePrueba(correo: unknown): boolean {
  const dominio = dominioDeCorreo(correo);
  return dominio !== null && DOMINIOS_DE_PRUEBA.includes(dominio);
}

/**
 * Patron ILIKE para un dominio: `%@dominio`, con `%`, `_` y `\` escapados para
 * que un dominio nunca se lea como comodin.
 */
export function patronDeDominio(dominio: string): string {
  return `%@${dominio.replace(/[\\%_]/g, (caracter) => `\\${caracter}`)}`;
}

/** Parte una lista en trozos de `tamano`, para filtros .in() que no alarguen la URL. */
export function enTrozos<T>(lista: readonly T[], tamano: number): T[][] {
  if (!Number.isInteger(tamano) || tamano < 1) {
    throw new RangeError("El tamano del trozo tiene que ser un entero positivo");
  }
  const trozos: T[][] = [];
  for (let inicio = 0; inicio < lista.length; inicio += tamano) {
    trozos.push(lista.slice(inicio, inicio + tamano));
  }
  return trozos;
}

export interface ConteoComunidad {
  /** Perfiles que cuentan como usuarios reales. */
  usuarios: number;
  /** De ellos, con el Modo Vendedor encendido (no quiere decir que hayan publicado). */
  conModoVendedor: number;
  /** Perfiles de cuentas internas: existen pero no cuentan. */
  excluidas: number;
  /** Perfiles con correo de un dominio de prueba que no estan en cuentas_internas: cuentan, con aviso. */
  sinMarcar: number;
}

/**
 * Cuentas de la comunidad sin las internas.
 *
 * `perfilesInternos` son los perfiles que existen de las cuentas de
 * cuentas_internas: una cuenta interna sin perfil no resta nada, porque
 * tampoco esta en el total. `idsDeDominioDePrueba` son los perfiles con correo
 * de un dominio de prueba; los que no son internos van a `sinMarcar`. Una
 * cuenta repetida o escrita en mayusculas cuenta una sola vez.
 */
export function resumirComunidad(entrada: {
  totalPerfiles: number;
  totalConModoVendedor: number;
  perfilesInternos: ReadonlyArray<{ id: string; es_vendedor: boolean | null }>;
  idsDeDominioDePrueba: ReadonlyArray<string>;
}): ConteoComunidad {
  const internos = new Map(entrada.perfilesInternos.map((perfil) => [perfil.id.toLowerCase(), perfil]));
  const internosConModoVendedor = [...internos.values()].filter((perfil) => perfil.es_vendedor === true).length;
  const sinMarcar = new Set(
    entrada.idsDeDominioDePrueba.map((id) => id.toLowerCase()).filter((id) => !internos.has(id)),
  ).size;
  return {
    usuarios: Math.max(0, entrada.totalPerfiles - internos.size),
    conModoVendedor: Math.max(0, entrada.totalConModoVendedor - internosConModoVendedor),
    excluidas: internos.size,
    sinMarcar,
  };
}

/** Nota bajo el total de la comunidad; null si no hay cuentas internas. */
export function notaDeComunidad(excluidas: number): string | null {
  if (excluidas <= 0) return null;
  return excluidas === 1
    ? "Sin contar 1 cuenta interna (del equipo, de prueba o de demostración)"
    : `Sin contar ${excluidas} cuentas internas (del equipo, de prueba y de demostración)`;
}

/** Aviso cuando hay cuentas con correo de prueba sin marcar; null si no hay. */
export function avisoSinMarcar(sinMarcar: number): string | null {
  if (sinMarcar <= 0) return null;
  return sinMarcar === 1
    ? "1 cuenta con correo de prueba no está marcada como interna: cuenta como real hasta que se marque."
    : `${sinMarcar} cuentas con correo de prueba no están marcadas como internas: cuentan como reales hasta que se marquen.`;
}
