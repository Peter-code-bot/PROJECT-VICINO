import type { UnidadPrecio } from "@vicino/shared";
import { borrarPorPrefijo } from "@/lib/borrar-por-prefijo";

/** Una por cuenta: en un telefono con varias, cada quien recupera lo suyo. */
const PREFIJO_RESPALDO = "vicino:publicar:";
const DURA_MS = 24 * 60 * 60 * 1000;

export interface TextosDePublicar { titulo: string; descripcion: string; precio: string }
export const SIN_TEXTOS: TextosDePublicar = { titulo: "", descripcion: "", precio: "" };

export interface RespaldoDePublicar extends TextosDePublicar {
  categories: { slug: string; is_primary: boolean }[];
  /** null: no se guardo, o es un valor que esta version no conoce. */
  tipo: "producto" | "servicio" | null;
  modoPrecio: string | null;
  /** Por que se cobra el precio. null: sin elegir, o el respaldo es de antes de que se preguntara. */
  unidad: string | null;
  /** El id con el que se mando sin saber si quedo: volver a mandarlo no crea otra. */
  enDuda: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIPOS = ["producto", "servicio"] as const;
const MODOS_PRECIO = ["precio", "cotizacion", "reservacion"] as const;
const UNIDADES: readonly UnidadPrecio[] = ["hora", "dia", "noche", "mes", "pieza", "kilo"];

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
      categories,
      tipo: TIPOS.find((tipo) => tipo === guardado.tipo) ?? null,
      modoPrecio: MODOS_PRECIO.find((modo) => modo === guardado.modoPrecio) ?? null,
      unidad: UNIDADES.find((unidad) => unidad === guardado.unidad) ?? null,
      enDuda: UUID.test(texto(guardado.enDuda)) ? texto(guardado.enDuda) : null,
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
    // Pero uno anterior, sin la duda, haria publicar dos veces al volver.
    if (respaldo.enDuda) borrarRespaldo(userId);
  }
}

/** Los vencidos de cualquier cuenta de este telefono: quien no vuelve a entrar no los borraria nunca. */
export function borrarVencidos(): void {
  try {
    const claves = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
    // Leerlo basta: si vencio, lo quita.
    for (const clave of claves) if (clave?.startsWith(PREFIJO_RESPALDO)) leerRespaldo(clave.slice(PREFIJO_RESPALDO.length));
  } catch {
    // Sin almacen no hay nada que borrar.
  }
}

let salidas = 0;
/** Cuantas veces se salio de una cuenta en esta pagina: un formulario abierto desde antes ya no guarda nada. */
export const salidasHastaAhora = (): number => salidas;

/** Al salir: los de todas las cuentas de este telefono, y lo que quede por guardarse. */
export function olvidarRespaldos(): void {
  salidas += 1;
  borrarPorPrefijo(PREFIJO_RESPALDO);
}

export function borrarRespaldo(userId: string): void {
  try {
    localStorage.removeItem(PREFIJO_RESPALDO + userId);
  } catch {
    // Nada que hacer: vence solo.
  }
}
