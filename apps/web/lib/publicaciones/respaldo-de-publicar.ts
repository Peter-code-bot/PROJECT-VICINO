/** Una por cuenta: en un telefono con varias, cada quien recupera lo suyo. */
export const PREFIJO_RESPALDO = "vicino:publicar:";
const DURA_MS = 24 * 60 * 60 * 1000;

export interface TextosDePublicar { titulo: string; descripcion: string; precio: string }
export const SIN_TEXTOS: TextosDePublicar = { titulo: "", descripcion: "", precio: "" };

export interface RespaldoDePublicar extends TextosDePublicar {
  categories: { slug: string; is_primary: boolean }[];
  /** Se mando y no llego la respuesta: puede que ya este publicada. */
  conDuda: boolean;
}

const objeto = (valor: unknown): valor is Record<string, unknown> => typeof valor === "object" && valor !== null;
const texto = (valor: unknown) => (typeof valor === "string" ? valor : "");

/** Lo que esta cuenta dejo a medias en Publicar hace menos de un dia. Nunca lanza: sin almacen, no hay respaldo. */
export function leerRespaldo(userId: string): RespaldoDePublicar | null {
  try {
    const guardado: unknown = JSON.parse(localStorage.getItem(PREFIJO_RESPALDO + userId) ?? "null");
    if (!objeto(guardado) || typeof guardado.cuando !== "number") return null;
    const edad = Date.now() - guardado.cuando;
    // Con el reloj del telefono movido hacia atras no se sabe cuanto tiene.
    if (edad < 0 || edad >= DURA_MS) {
      borrarRespaldo(userId);
      return null;
    }
    const categories = (Array.isArray(guardado.categories) ? guardado.categories : []).flatMap((categoria: unknown) =>
      objeto(categoria) && typeof categoria.slug === "string" ? [{ slug: categoria.slug, is_primary: categoria.is_primary === true }] : []);
    return {
      titulo: texto(guardado.titulo), descripcion: texto(guardado.descripcion), precio: texto(guardado.precio),
      categories, conDuda: guardado.conDuda === true,
    };
  } catch {
    return null;
  }
}

/** Sin nada escrito no deja un respaldo vacio: quita el que hubiera. */
export function guardarRespaldo(userId: string, respaldo: RespaldoDePublicar): void {
  const { titulo, descripcion, precio, categories } = respaldo;
  if (!titulo.trim() && !descripcion.trim() && !precio.trim() && categories.length === 0) {
    borrarRespaldo(userId);
    return;
  }
  try {
    localStorage.setItem(PREFIJO_RESPALDO + userId, JSON.stringify({ ...respaldo, cuando: Date.now() }));
  } catch {
    // Navegacion privada, lleno o bloqueado: el formulario sigue igual, solo sin respaldo.
  }
}

export function borrarRespaldo(userId: string): void {
  try {
    localStorage.removeItem(PREFIJO_RESPALDO + userId);
  } catch {
    // Nada que hacer: vence solo.
  }
}
