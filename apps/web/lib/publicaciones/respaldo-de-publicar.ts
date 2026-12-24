import type { UnidadPrecio } from "@vicino/shared";
import { borrarPorPrefijo } from "@/lib/borrar-por-prefijo";
import { diasDelFormulario, type DiasDeAtencion } from "@/lib/citas/dias-de-atencion";

/** Una por cuenta: en un telefono con varias, cada quien recupera lo suyo. */
export const PREFIJO_RESPALDO = "vicino:publicar:";
export const DURA_MS = 24 * 60 * 60 * 1000;

export interface TextosDePublicar { titulo: string; descripcion: string; precio: string }
export const SIN_TEXTOS: TextosDePublicar = { titulo: "", descripcion: "", precio: "" };

/** Lo demas que se elige en el formulario, menos las fotos y la ubicacion. */
export interface DetallesDePublicar {
  estado: string;
  color: string;
  negociable: boolean;
  /** null: nadie la eligio y sale la que toca. */
  entrega: string | null;
  citas: boolean;
  empiezan: string;
  terminan: string;
  duran: string;
  dias: DiasDeAtencion;
}
export const SIN_DETALLES: DetallesDePublicar = {
  estado: "", color: "", negociable: false, entrega: null, citas: false, empiezan: "09:00", terminan: "18:00", duran: "60", dias: null,
};

export interface RespaldoDePublicar extends TextosDePublicar {
  categories: { slug: string; is_primary: boolean }[];
  /** null: no se guardo, o es un valor que esta version no conoce. */
  tipo: "producto" | "servicio" | null;
  modoPrecio: string | null;
  /** Por que se cobra el precio. null: sin elegir, o el respaldo es de antes de que se preguntara. */
  unidad: string | null;
  detalles: DetallesDePublicar;
  /** El id con el que se mando sin saber si quedo: volver a mandarlo no crea otra. */
  enDuda: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIPOS = ["producto", "servicio"] as const;
const MODOS_PRECIO = ["precio", "cotizacion", "reservacion"] as const;
const UNIDADES: readonly UnidadPrecio[] = ["hora", "dia", "noche", "mes", "pieza", "kilo"];

const ESTADOS = ["nuevo", "como_nuevo", "bueno", "aceptable", "para_piezas"] as const;
const DURACIONES = ["5", "10", "15", "20", "30", "45", "60", "90", "120", "240"] as const;
const MEDIA_HORA = /^(?:[01]\d|2[0-3]):[03]0$/;

const objeto = (valor: unknown): valor is Record<string, unknown> => typeof valor === "object" && valor !== null;
const texto = (valor: unknown) => (typeof valor === "string" ? valor : "");

/** Un valor que esta version no conoce vuelve como si no se hubiera tocado. */
function leerDetalles(guardado: Record<string, unknown>): DetallesDePublicar {
  const detalles = objeto(guardado.detalles) ? guardado.detalles : {};
  const hora = (valor: unknown, deSiempre: string) => (MEDIA_HORA.test(texto(valor)) ? texto(valor) : deSiempre);
  return {
    estado: ESTADOS.find((estado) => estado === detalles.estado) ?? SIN_DETALLES.estado,
    color: texto(detalles.color).slice(0, 40),
    negociable: detalles.negociable === true,
    // Si ya no se ofrece, el formulario pone la que toca.
    entrega: texto(detalles.entrega) || SIN_DETALLES.entrega,
    // Una reservacion pide citas, tambien en un respaldo que no las apunto.
    citas: typeof detalles.citas === "boolean" ? detalles.citas : guardado.modoPrecio === "reservacion",
    empiezan: hora(detalles.empiezan, SIN_DETALLES.empiezan),
    terminan: hora(detalles.terminan, SIN_DETALLES.terminan),
    duran: DURACIONES.find((duran) => duran === detalles.duran) ?? SIN_DETALLES.duran,
    dias: (Array.isArray(detalles.dias) ? diasDelFormulario(detalles.dias.join(",")) : null)?.dias ?? SIN_DETALLES.dias,
  };
}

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
      detalles: leerDetalles(guardado),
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
