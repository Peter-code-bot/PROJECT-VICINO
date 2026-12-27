import { publicProfileName } from "@vicino/shared";
import type { MiembroComunidad, RolComunidad } from "./tipos";

export type { RolComunidad };

/** Integrantes por pagina del padron (cajon y administrar). */
export const PAGINA_PADRON = 50;

/** Cursor del padron: el par (joined_at, user_id) tal cual lo devolvio la lectura. */
export interface CursorPadron {
  joined_at: string;
  user_id: string;
}

/** Columnas del padron, con el perfil embebido por la FK. */
export const SELECT_PADRON =
  "user_id, role, joined_at, profiles!community_members_user_id_fkey(nombre, foto, es_vendedor, seller_type, nombre_negocio)";

type PerfilPadron = { nombre: string; foto: string | null };

/** Fila cruda de community_members con el perfil embebido. */
export interface FilaPadron {
  user_id: string;
  role: string;
  joined_at: string;
  profiles: PerfilPadron | PerfilPadron[] | null;
}

/**
 * Espejo de la base: nadie saca al dueno ni se saca a si mismo; el dueno saca
 * a miembros y moderadores; un moderador solo a miembros. La base vuelve a
 * comprobarlo: esto solo decide si se pinta el boton.
 */
export function puedoSacar(miRol: RolComunidad, rolDelOtro: RolComunidad, esYo: boolean): boolean {
  if (esYo || rolDelOtro === "owner") return false;
  if (miRol === "owner") return true;
  return miRol === "moderator" && rolDelOtro === "member";
}

/**
 * Cursor de la siguiente pagina: solo si la pagina vino llena. Devuelve una
 * copia con joined_at EXACTAMENTE como llego (nunca pasa por Date: perderia
 * los microsegundos y repetiria o saltaria filas).
 */
export function siguienteCursorPadron(
  filas: ReadonlyArray<{ joined_at: string; user_id: string }>,
  pagina: number,
): CursorPadron | null {
  const ultimo = filas[filas.length - 1];
  if (!ultimo || filas.length < pagina) return null;
  return { joined_at: ultimo.joined_at, user_id: ultimo.user_id };
}

function entrecomillar(valor: string): string {
  return `"${valor.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Argumento de `.or(...)` para pedir lo que sigue al cursor en orden
 * ascendente por (joined_at, user_id). Los valores van entre comillas porque
 * el timestamp lleva `:` y `+`.
 */
export function filtroPadronDespuesDe(cursor: CursorPadron): string {
  const t = entrecomillar(cursor.joined_at);
  const u = entrecomillar(cursor.user_id);
  return `joined_at.gt.${t},and(joined_at.eq.${t},user_id.gt.${u})`;
}

/**
 * PostgREST devuelve el embed como objeto o como array; una fila sin perfil
 * se descarta en vez de pintarse sin nombre.
 */
export function normalizarPadron(filas: FilaPadron[]): MiembroComunidad[] {
  return filas.flatMap((f) => {
    const perfil = Array.isArray(f.profiles) ? f.profiles[0] : f.profiles;
    if (!perfil) return [];
    return [
      {
        user_id: f.user_id,
        role: f.role,
        joined_at: f.joined_at,
        nombre: publicProfileName(perfil),
        foto: perfil.foto ?? null,
      },
    ];
  });
}

/** A quienes se les puede pasar la comunidad: todos menos quien la administra, y primero los moderadores. */
export function aQuienPasarla(lista: readonly MiembroComunidad[]): MiembroComunidad[] {
  const modera = (m: MiembroComunidad): boolean => m.role === "moderator";
  const personas = lista.filter((m) => m.role !== "owner");
  return [...personas.filter(modera), ...personas.filter((m) => !modera(m))];
}

/** La lista sin esa persona (nueva lista; la original no se toca). */
export function quitarDelPadron(lista: MiembroComunidad[], userId: string): MiembroComunidad[] {
  return lista.filter((m) => m.user_id !== userId);
}

/** La lista con el rol de una persona cambiado (nueva lista; la original no se toca). */
export function cambiarRolEnPadron(lista: MiembroComunidad[], userId: string, role: string): MiembroComunidad[] {
  return lista.map((m) => (m.user_id === userId ? { ...m, role } : m));
}

/** Une una pagina nueva sin repetir a nadie (por si el padron cambio entre pedidos). */
export function unirPadron(actual: MiembroComunidad[], nuevos: MiembroComunidad[]): MiembroComunidad[] {
  const vistos = new Set(actual.map((m) => m.user_id));
  return [...actual, ...nuevos.filter((m) => !vistos.has(m.user_id))];
}
