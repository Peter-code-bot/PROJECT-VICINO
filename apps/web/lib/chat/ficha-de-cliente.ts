/**
 * Las etiquetas y el recordatorio que quien vende guarda de un cliente. Solo
 * los ve quien los escribio: la base no se los da a nadie mas
 * (20261226000100_fichas_de_cliente.sql).
 */
import { traducirError } from "@/lib/errores/traducir";
import { reportarError } from "@/lib/observability/reportar";
import type { ContextoChat } from "./contexto";

export interface FichaDeCliente {
  etiquetas: string[];
  /** Cuando escribirle, en ISO. Al llegar la hora pasa a la campana y se quita de aqui. */
  recordarEl: string | null;
  recordarQue: string;
}

export const FICHA_VACIA: FichaDeCliente = { etiquetas: [], recordarEl: null, recordarQue: "" };

/** Los mismos topes que la tabla. */
export const MAX_ETIQUETAS = 5;
export const MAX_LARGO_ETIQUETA = 24;
export const MAX_RECORDAR_QUE = 140;

const igual = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** La lista con la etiqueta nueva; la misma lista si no entra (vacia, repetida o ya hay cinco). */
export function conEtiqueta(etiquetas: string[], nueva: string): string[] {
  const limpia = nueva.replace(/\s+/g, " ").trim().slice(0, MAX_LARGO_ETIQUETA).trim();
  if (!limpia || etiquetas.length >= MAX_ETIQUETAS || etiquetas.some((e) => igual(e, limpia))) return etiquetas;
  return [...etiquetas, limpia];
}

/** Las que ya usa con otros clientes, de la mas a la menos usada, sin las que este ya tiene. */
export function etiquetasSugeridas(usadas: readonly string[][], puestas: readonly string[]): string[] {
  const cuenta = new Map<string, { texto: string; veces: number }>();
  for (const texto of usadas.flat()) {
    const ya = cuenta.get(texto.toLowerCase());
    if (ya) ya.veces += 1;
    else cuenta.set(texto.toLowerCase(), { texto, veces: 1 });
  }
  return [...cuenta.values()]
    .filter(({ texto }) => !puestas.some((p) => igual(p, texto)))
    .sort((a, b) => b.veces - a.veces || a.texto.localeCompare(b.texto, "es"))
    .map(({ texto }) => texto);
}

/** Las filas de la lista de chats que llevan esa etiqueta; con null, todas. */
export function conEsaEtiqueta<T>(filas: readonly T[], etiqueta: string | null, etiquetasDe: (fila: T) => readonly string[]): readonly T[] {
  return etiqueta === null ? filas : filas.filter((fila) => etiquetasDe(fila).some((e) => igual(e, etiqueta)));
}

/** Dentro de tantos dias, a las 9 de la mañana de este telefono. */
export function alas9(dias: number, ahora = new Date()): Date {
  return new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate() + dias, 9, 0);
}

const dos = (n: number) => String(n).padStart(2, "0");
/** Lo que pide un <input type="datetime-local">: la hora de este telefono, sin zona. */
export function paraCampo(fecha: Date | string): string {
  const f = new Date(fecha);
  return `${f.getFullYear()}-${dos(f.getMonth() + 1)}-${dos(f.getDate())}T${dos(f.getHours())}:${dos(f.getMinutes())}`;
}

type Resultado<T> = { ok: true; datos: T } | { ok: false; error: string };
interface Fila { cliente_id: string; etiquetas: string[]; recordar_el: string | null; recordar_que: string | null }
const COLUMNAS = "cliente_id, etiquetas, recordar_el, recordar_que";

const deFila = (f: Fila): FichaDeCliente => ({ etiquetas: f.etiquetas, recordarEl: f.recordar_el, recordarQue: f.recordar_que ?? "" });

function fallo(error: unknown, generico: string, op: string): { ok: false; error: string } {
  return { ok: false, error: traducirError(error, generico, (limpio) => reportarError(limpio, { tags: { feature: "chat", op } })) };
}

const NO_CARGARON = "No pudimos cargar tus etiquetas. Inténtalo de nuevo.";
const NO_SE_GUARDARON = "No pudimos guardar tus cambios. Inténtalo de nuevo.";
/** Sin decir donde: tambien la cambia la base, al llegar la hora del recordatorio. */
export const YA_HABIA_CAMBIADO = "No se guardó porque esto ya había cambiado. Aquí está lo más nuevo: revísalo y guarda otra vez.";

export async function leerFicha({ supabase, userId }: ContextoChat, clienteId: string, siFalla = NO_CARGARON): Promise<Resultado<FichaDeCliente>> {
  const { data, error } = await supabase.from("fichas_de_cliente").select(COLUMNAS)
    .eq("user_id", userId).eq("cliente_id", clienteId).maybeSingle();
  if (error) return fallo(error, siFalla, "leer_ficha_de_cliente");
  return { ok: true, datos: data ? deFila(data) : FICHA_VACIA };
}

/** Todas las propias, por cliente. */
export async function leerFichas({ supabase, userId }: ContextoChat): Promise<Resultado<Map<string, FichaDeCliente>>> {
  const { data, error } = await supabase.from("fichas_de_cliente").select(COLUMNAS).eq("user_id", userId);
  if (error) return fallo(error, NO_CARGARON, "leer_fichas_de_cliente");
  return { ok: true, datos: new Map(data.map((f) => [f.cliente_id, deFila(f)])) };
}

/** Para saber si dos fichas dicen lo mismo: la base devuelve la hora escrita de otra forma, y la nota sin espacios. */
const loQueDice = ({ etiquetas, recordarEl, recordarQue }: FichaDeCliente) =>
  JSON.stringify([etiquetas, recordarEl && Date.parse(recordarEl), recordarEl && recordarQue.trim()]);

/**
 * Se escribe la ficha entera, asi que antes se mira si sigue como esta persona la leyo. Si no, la cambiaron en otro
 * telefono: no se escribe encima y se devuelve lo que hay en `ahora`. Se compara el contenido porque la tabla no guarda
 * cuando cambio, y aqui y no en el filtro de la escritura porque ahi las notas irian en la direccion de la peticion.
 */
export async function guardarFicha(contexto: ContextoChat, clienteId: string, ficha: FichaDeCliente, leida: FichaDeCliente): Promise<Resultado<null> & { ahora?: FichaDeCliente }> {
  const { supabase, userId } = contexto;
  const hay = await leerFicha(contexto, clienteId, NO_SE_GUARDARON);
  if (!hay.ok) return hay;
  // Ya dice lo que se quiere guardar: el intento de antes si llego y lo que se perdio fue la respuesta.
  if (loQueDice(hay.datos) === loQueDice(ficha)) return { ok: true, datos: null };
  if (loQueDice(hay.datos) !== loQueDice(leida)) return { ok: false, error: YA_HABIA_CAMBIADO, ahora: hay.datos };
  const tabla = supabase.from("fichas_de_cliente");
  const vacia = ficha.etiquetas.length === 0 && ficha.recordarEl === null;
  // user_id no viaja: lo pone la base con la sesion, y nadie lo puede escribir.
  const { error } = vacia
    ? await tabla.delete().eq("user_id", userId).eq("cliente_id", clienteId)
    : await tabla.upsert({
        cliente_id: clienteId,
        etiquetas: ficha.etiquetas,
        recordar_el: ficha.recordarEl,
        recordar_que: ficha.recordarEl ? ficha.recordarQue.trim() || null : null,
      }, { onConflict: "user_id,cliente_id" });
  if (error) return fallo(error, NO_SE_GUARDARON, "guardar_ficha_de_cliente");
  return { ok: true, datos: null };
}
