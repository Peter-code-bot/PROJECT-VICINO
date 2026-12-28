/**
 * Lo escrito en el muro o en un hilo sobrevive a ir a otra pantalla y volver.
 * Vive en sessionStorage, en esta pestaña y hasta cerrarla, como los otros
 * borradores de comunidades. Las fotos no caben: solo se recuerda que las había.
 */
import { z } from "zod";

/** `hiloId` null = el muro de la comunidad. */
export interface DondeBorradorMuro {
  communityId: string;
  userId: string;
  hiloId: string | null;
}

const borradorSchema = z.object({
  texto: z.string(),
  fotos: z.boolean(),
  /** El último envío sin confirmar: con su misma clave, repetirlo no publica dos veces. */
  intento: z.object({ contenido: z.string(), clave: z.string() }).nullable(),
});
export type BorradorMuro = z.infer<typeof borradorSchema>;

const clave = ({ communityId, userId, hiloId }: DondeBorradorMuro) =>
  `vicino:borrador-muro:${communityId}:${userId}:${hiloId ?? "muro"}`;

/** null si no hay nada pendiente o si lo guardado no se entiende. */
export function leerBorradorMuro(donde: DondeBorradorMuro): BorradorMuro | null {
  try {
    const leido = borradorSchema.safeParse(JSON.parse(sessionStorage.getItem(clave(donde)) ?? "null"));
    return leido.success ? leido.data : null;
  } catch {
    return null;
  }
}

/** Sin texto deja de haber algo pendiente. */
export function recordarBorradorMuro(donde: DondeBorradorMuro, borrador: BorradorMuro | null): void {
  try {
    if (!borrador?.texto.trim()) sessionStorage.removeItem(clave(donde));
    else sessionStorage.setItem(clave(donde), JSON.stringify(borrador));
  } catch {
    // Sin almacenamiento no sobrevive; el cuadro funciona igual.
  }
}
