import * as Sentry from "@sentry/nextjs";
import type { UnidadPrecio } from "@vicino/shared";

/** Vacío no la nombra: al publicar queda sin unidad, y al editar, la que tenía. */
export type UnidadPorGuardar = { unidad_precio?: UnidadPrecio | null };

/** La base todavía no tiene la columna. PostgREST rechaza la petición antes de escribir, así que se puede repetir. */
const noConoceLaColumna = ({ code, message }: { code: string; message: string }) =>
  (code === "PGRST204" || code === "42703") && message.includes("unidad_precio");

/**
 * Publica o edita con la unidad del precio, y si la base no la conoce, sin ella: es un extra del precio.
 * `faltaUnidad` dice que se eligió una y no quedó.
 */
export async function guardarConUnidad<R extends { error: { code: string; message: string } | null }>(
  unidad: UnidadPorGuardar,
  guardar: (unidad: UnidadPorGuardar) => PromiseLike<R>,
): Promise<R & { faltaUnidad: boolean }> {
  const respuesta = await guardar(unidad);
  if (!("unidad_precio" in unidad) || !respuesta.error || !noConoceLaColumna(respuesta.error)) return { ...respuesta, faltaUnidad: false };
  // Quitar una que no existe no pierde nada; la que alguien eligió, sí.
  const faltaUnidad = Boolean(unidad.unidad_precio);
  if (faltaUnidad) {
    Sentry.captureMessage("unidad_precio: la base no tiene la columna; se guardó sin ella", { level: "warning", tags: { action: "unidad_precio" } });
  }
  return { ...(await guardar({})), faltaUnidad };
}

const SIN_UNIDAD = {
  publicar: "Tu publicación ya salió, pero todavía no pudimos guardar por qué se cobra: el precio se ve solo. En unos minutos vuelve a tocar «Publicar» para terminar: no saldrá repetida.",
  guardar: "Se guardó todo menos por qué se cobra el precio. En unos minutos vuelve a tocar «Guardar» para terminar.",
} as const;

/** El aviso de que la publicación quedó con el precio solo. `guardada` deja abierto el formulario para terminarla. */
export function publicadaSinUnidad(falta: boolean, formData: FormData): { error: string; guardada: true } | null {
  // Solo el alta manda `publicacion_id`, también en el toque que la termina.
  return falta ? { error: SIN_UNIDAD[formData.has("publicacion_id") ? "publicar" : "guardar"], guardada: true } : null;
}
