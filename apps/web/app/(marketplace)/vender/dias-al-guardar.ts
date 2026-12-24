import { diasDelFormulario } from "@/lib/citas/dias-de-atencion";

/** Los días por escribir. Vacía deja los que ya tenga la publicación. */
interface ColumnaDeDias {
  appointment_days?: number[] | null;
}

/**
 * Los días que trae el formulario. Solo los manda con las citas encendidas: el de una pestaña de antes, o uno que no
 * pudo leer los guardados, no los manda y no los toca.
 */
export function diasPorGuardar(formData: FormData): { columna: ColumnaDeDias } | { error: string } {
  const texto = formData.get("appointment_days");
  if (formData.get("allow_appointments") !== "true" || typeof texto !== "string") return { columna: {} };
  const elegidos = diasDelFormulario(texto);
  return elegidos ? { columna: { appointment_days: elegidos.dias } } : { error: "Elige al menos un día para dar citas." };
}

/** PostgREST contesta PGRST204 a una columna que no conoce, y Postgres, 42703. Ninguno llega a escribir. */
const noTieneLaColumna = (error: { code: string; message: string } | null) =>
  error !== null && ["PGRST204", "42703"].includes(error.code) && error.message.includes("appointment_days");

/**
 * Escribe la publicación con sus días. Si la base todavía no tiene dónde guardarlos, escribe lo demás; `faltanDias`
 * dice que lo elegido no quedó. Todos los días no hace falta guardarlos: es lo que la base ya hace.
 */
export async function guardarConDias<R extends { error: { code: string; message: string } | null }>(
  columna: ColumnaDeDias,
  escribir: (columna: ColumnaDeDias) => PromiseLike<R>,
): Promise<R & { faltanDias: boolean }> {
  const escritura = await escribir(columna);
  if (!noTieneLaColumna(escritura.error)) return { ...escritura, faltanDias: false };
  return { ...(await escribir({})), faltanDias: Boolean(columna.appointment_days) };
}

const SIN_DIAS = {
  publicar: "Tu publicación ya salió, pero todavía no pudimos guardar los días que atiendes: por ahora son todos. En unos minutos vuelve a tocar «Publicar» para terminar: no saldrá repetida.",
  guardar: "Se guardó todo menos los días que atiendes. En unos minutos vuelve a tocar «Guardar» para terminar.",
} as const;

/** El aviso de que la publicación quedó sin sus días. `guardada` deja abierto el formulario para terminarla. */
export function publicadaSinDias(faltan: boolean, formData: FormData): { error: string; guardada: true } | null {
  // Solo el alta manda `publicacion_id`, también en el toque que la termina.
  return faltan ? { error: SIN_DIAS[formData.has("publicacion_id") ? "publicar" : "guardar"], guardada: true } : null;
}
