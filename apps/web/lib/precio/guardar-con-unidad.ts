import * as Sentry from "@sentry/nextjs";
import type { UnidadPrecio } from "@vicino/shared";

/** Vacío no la nombra: al publicar queda sin unidad, y al editar, la que tenía. */
export type UnidadPorGuardar = { unidad_precio?: UnidadPrecio | null };

/** La base todavía no tiene la columna. PostgREST rechaza la petición antes de escribir, así que se puede repetir. */
const noConoceLaColumna = ({ code, message }: { code: string; message: string }) =>
  (code === "PGRST204" || code === "42703") && message.includes("unidad_precio");

/** Publica o edita con la unidad del precio, y si la base no la conoce, sin ella: es un extra del precio. */
export async function guardarConUnidad<R extends { error: { code: string; message: string } | null }>(
  unidad: UnidadPorGuardar,
  guardar: (unidad: UnidadPorGuardar) => PromiseLike<R>,
): Promise<R> {
  const respuesta = await guardar(unidad);
  if (!("unidad_precio" in unidad) || !respuesta.error || !noConoceLaColumna(respuesta.error)) return respuesta;
  // Quitar una que no existe no pierde nada; la que alguien eligió, sí.
  if (unidad.unidad_precio) {
    Sentry.captureMessage("unidad_precio: la base no tiene la columna; se guardó sin ella", { level: "warning", tags: { action: "unidad_precio" } });
  }
  return guardar({});
}
