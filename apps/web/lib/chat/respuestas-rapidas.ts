/**
 * Respuestas rapidas del chat: textos propios con un nombre, para no escribir
 * lo mismo a cada cliente. Aqui van las cuentas; la pantalla esta en
 * chat/[id]/respuestas-rapidas.tsx.
 *
 * Poner una en la caja NUNCA la envia: la persona la revisa y toca enviar.
 */
import { traducirError } from "@/lib/errores/traducir";
import { reportarError } from "@/lib/observability/reportar";
import type { ContextoChat } from "./contexto";

export interface RespuestaRapida {
  id: string;
  nombre: string;
  texto: string;
}
export type BorradorDeRespuesta = Pick<RespuestaRapida, "nombre" | "texto">;

/** Los mismos topes que la tabla (20261226000000_respuestas_rapidas.sql). */
export const MAX_RESPUESTAS = 20;
export const MAX_NOMBRE = 40;
export const MAX_TEXTO = 1000;
/** El maxLength de la caja del chat. */
export const MAX_MENSAJE = 2000;

const paraBuscar = (texto: string) =>
  texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

/** Lo que se busca con «/»: null si la caja no es una busqueda. «/ algo», «hola/» y lo de varios renglones son mensajes. */
export function busquedaConBarra(caja: string): string | null {
  if (!caja.startsWith("/") || /^\/\s|\n/.test(caja) || caja.length > MAX_NOMBRE + 1) return null;
  return caja.slice(1);
}

/** Las que tienen eso en el nombre; primero las que empiezan asi. */
export function buscarRespuestas(respuestas: readonly RespuestaRapida[], buscado: string): RespuestaRapida[] {
  const clave = paraBuscar(buscado);
  const lugar = (r: RespuestaRapida) => paraBuscar(r.nombre).indexOf(clave);
  return respuestas
    .filter((r) => lugar(r) >= 0)
    .sort((a, b) => Number(lugar(a) > 0) - Number(lugar(b) > 0));
}

/**
 * Como queda la caja con la respuesta puesta: en lugar de la busqueda con «/»,
 * o detras de lo que ya se escribio. null si no cabe: cortarla sin decirlo
 * mandaria media respuesta.
 */
export function ponerEnLaCaja(caja: string, texto: string): string | null {
  const antes = busquedaConBarra(caja) === null ? caja.trimEnd() : "";
  const queda = antes ? `${antes} ${texto}` : texto;
  return queda.length > MAX_MENSAJE ? null : queda;
}

/** Como se guarda: en un renglon. Los saltos se vuelven espacios al guardar, no al enviar. */
export function limpiarBorrador({ nombre, texto }: BorradorDeRespuesta): BorradorDeRespuesta {
  const unRenglon = (s: string) => s.replace(/\s*[\r\n]+\s*/g, " ").trim();
  return { nombre: unRenglon(nombre), texto: unRenglon(texto) };
}

/** En orden alfabetico, como se leen: «Ñ» despues de «N» y sin contar acentos ni mayusculas. */
export function enOrden(respuestas: readonly RespuestaRapida[]): RespuestaRapida[] {
  return [...respuestas].sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
}

type Resultado<T> = { ok: true; datos: T } | { ok: false; error: string; yaNoExiste?: true };

const COLUMNAS = "id, nombre, texto";

function fallo(error: unknown, generico: string, op: string): { ok: false; error: string } {
  return { ok: false, error: traducirError(error, generico, (limpio) => reportarError(limpio, { tags: { feature: "chat", op } })) };
}

export async function leerRespuestas({ supabase, userId }: ContextoChat): Promise<Resultado<RespuestaRapida[]>> {
  const { data, error } = await supabase.from("respuestas_rapidas").select(COLUMNAS).eq("user_id", userId);
  if (error) return fallo(error, "No pudimos cargar tus respuestas. Inténtalo de nuevo.", "leer_respuestas_rapidas");
  return { ok: true, datos: enOrden(data) };
}

export async function guardarRespuesta(
  { supabase, userId }: ContextoChat,
  borrador: BorradorDeRespuesta,
  id: string | null,
): Promise<Resultado<RespuestaRapida>> {
  const tabla = supabase.from("respuestas_rapidas");
  const { data, error } = id
    ? await tabla.update(borrador).eq("id", id).eq("user_id", userId).select(COLUMNAS).maybeSingle()
    : await tabla.insert(borrador).select(COLUMNAS).single();
  if (error?.code === "23505") return { ok: false, error: "Ya tienes una respuesta con ese nombre." };
  if (error) return fallo(error, "No pudimos guardar tu respuesta. Inténtalo de nuevo.", "guardar_respuesta_rapida");
  // Se borro en otro telefono mientras se editaba aqui.
  if (!data) return { ok: false, error: "Esa respuesta ya no existe. Toca Guardar otra vez para crearla.", yaNoExiste: true };
  return { ok: true, datos: data };
}

export async function borrarRespuesta({ supabase, userId }: ContextoChat, id: string): Promise<Resultado<null>> {
  const { error } = await supabase.from("respuestas_rapidas").delete().eq("id", id).eq("user_id", userId);
  if (error) return fallo(error, "No pudimos borrar tu respuesta. Inténtalo de nuevo.", "borrar_respuesta_rapida");
  return { ok: true, datos: null };
}
