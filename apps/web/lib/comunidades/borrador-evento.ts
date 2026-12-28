/**
 * Lo escrito en el formulario de un evento sobrevive a que la pagina se
 * recargue: en el telefono pasa sola, al cambiar de app o al abrir la camara.
 * Vive en sessionStorage, en esta pestaña y hasta cerrarla, como la descripcion
 * (borrador-descripcion.ts). La foto no cabe ahi: solo se recuerda que la habia.
 */
import { z } from "zod";
import { valoresIniciales, type ValoresEvento } from "./eventos/formulario-evento";
import type { EventoLeido } from "./eventos/vista-evento";

/** De quien es el borrador. `eventId` null = el de un evento nuevo. */
export interface DondeBorrador {
  communityId: string;
  userId: string;
  eventId: string | null;
}

export interface BorradorEvento {
  valores: ValoresEvento;
  /** Se quito la foto que el evento ya tenia. */
  sinFoto: boolean;
  /** Habia una foto elegida: hay que ponerla de nuevo. */
  conFoto: boolean;
  /** Se mando guardar y no se supo si quedo. */
  enDuda: boolean;
  /** Como estaba el evento al empezar a editarlo (huellaDelEvento). */
  base: string;
}

const valoresSchema = z
  .object({
    titulo: z.string(),
    descripcion: z.string(),
    fechaInicio: z.string(),
    horaInicio: z.string(),
    conFin: z.boolean(),
    fechaFin: z.string(),
    horaFin: z.string(),
    lugarNombre: z.string(),
    lugarDireccion: z.string(),
    lat: z.number().min(-90).max(90).nullable(),
    lng: z.number().min(-180).max(180).nullable(),
    cupo: z.string(),
  })
  // Las dos coordenadas o ninguna: media coordenada no es un punto.
  .refine((v) => (v.lat === null) === (v.lng === null)) satisfies z.ZodType<ValoresEvento>;

const borradorSchema = z.object({
  valores: valoresSchema,
  sinFoto: z.boolean(),
  conFoto: z.boolean(),
  enDuda: z.boolean(),
  base: z.string(),
}) satisfies z.ZodType<BorradorEvento>;

const clave = ({ communityId, userId, eventId }: DondeBorrador) =>
  `vicino:borrador-evento:${communityId}:${userId}:${eventId ?? "nuevo"}`;

/** null si no hay nada pendiente o si lo guardado no se entiende. */
export function leerBorradorEvento(donde: DondeBorrador): BorradorEvento | null {
  try {
    const leido = borradorSchema.safeParse(JSON.parse(sessionStorage.getItem(clave(donde)) ?? "null"));
    return leido.success ? leido.data : null;
  } catch {
    return null;
  }
}

/** Con null deja de haber algo pendiente. */
export function recordarBorradorEvento(donde: DondeBorrador, borrador: BorradorEvento | null): void {
  try {
    if (borrador === null) sessionStorage.removeItem(clave(donde));
    else sessionStorage.setItem(clave(donde), JSON.stringify(borrador));
  } catch {
    // Sin almacenamiento no sobrevive; el formulario funciona igual.
  }
}

/** Lo que el formulario edita de un evento. Quien asiste no cuenta. */
export function huellaDelEvento(evento: EventoLeido | null): string {
  return evento ? JSON.stringify([valoresIniciales(evento), evento.foto_path ?? null]) : "";
}

/** Los espacios de las orillas y el fin que se quito no se guardan: no cuentan como un cambio. */
function loQueSeGuarda(v: ValoresEvento): string {
  return JSON.stringify([
    v.titulo.trim(),
    v.descripcion.trim(),
    v.fechaInicio,
    v.horaInicio,
    v.conFin ? [v.fechaFin, v.horaFin] : null,
    v.lugarNombre.trim(),
    v.lugarDireccion.trim(),
    v.lat,
    v.lng,
    v.cupo,
  ]);
}

export function mismosValores(a: ValoresEvento, b: ValoresEvento): boolean {
  return loQueSeGuarda(a) === loQueSeGuarda(b);
}

/**
 * El borrador que hay que ofrecer al abrir, o null. `alDia` es false si el
 * evento cambio desde que se empezo a editar: ponerlo sin decirlo desharia el
 * cambio de la otra persona.
 */
export function borradorPorOfrecer(
  donde: DondeBorrador,
  evento: EventoLeido | null,
): (BorradorEvento & { alDia: boolean }) | null {
  const borrador = leerBorradorEvento(donde);
  if (!borrador) return null;
  const igual = mismosValores(borrador.valores, valoresIniciales(evento ?? undefined));
  const alDia = borrador.base === huellaDelEvento(evento);
  // En duda, ya igual y el evento cambio: si se guardo. Si no cambio, falta la foto.
  if (igual && ((borrador.enDuda && !alDia) || (!borrador.sinFoto && !borrador.conFoto))) return null;
  return { ...borrador, alDia };
}
