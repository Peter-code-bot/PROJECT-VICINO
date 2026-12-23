import { z } from "zod";
import type { Racha } from "@/lib/publicaciones/repartir-por-cuenta";

export interface FeedCursor {
  createdAt: string;
  id: string;
  /**
   * Cómo terminó la página anterior, para no juntar aquí más de la misma cuenta. El id de la
   * cuenta viaja en el cursor: es el mismo que está en la dirección pública de su tienda.
   */
  racha?: Racha;
}

const uuidSchema = z.string().uuid();
/** La cuenta solo se compara con otras: basta con que tenga la forma en que la base escribe un id. */
const cuentaRegex = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const isoTimestampRegex = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

/** `fecha|id` de la última que dio la base y, si se sabe, `|cuenta|seguidas` de la última que se enseñó. */
export function parseFeedCursor(cursor: string): { ok: true; cursor: FeedCursor } | { ok: false; error: string } {
  const parts = cursor.split("|");
  
  if (parts.length !== 2 && parts.length !== 4) {
    return { ok: false, error: "Cursor invalido" };
  }

  const [createdAt, id, cuenta, seguidas] = parts;
  if (!createdAt || !id) {
    return { ok: false, error: "Cursor invalido" };
  }

  if (!isoTimestampRegex.test(createdAt)) {
    return { ok: false, error: "Cursor invalido" };
  }

  const uuidParse = uuidSchema.safeParse(id);
  if (!uuidParse.success) {
    return { ok: false, error: "Cursor invalido" };
  }

  if (cuenta === undefined || seguidas === undefined) {
    return { ok: true, cursor: { createdAt, id } };
  }
  if (!cuentaRegex.test(cuenta) || !/^[12]$/.test(seguidas)) {
    return { ok: false, error: "Cursor invalido" };
  }

  return { ok: true, cursor: { createdAt, id, racha: { cuenta, seguidas: Number(seguidas) } } };
}

export function makeFeedCursor(createdAt: string, id: string, racha?: Racha): string {
  return [createdAt, id, ...(racha ? [racha.cuenta, racha.seguidas] : [])].join("|");
}
