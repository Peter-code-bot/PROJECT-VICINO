/**
 * Lo que las pantallas de eventos derivan de una fila: estado, textos, rutas y
 * el EventoCalendario. Funciones puras, sin "use client" ni "server-only": las
 * usan la pagina y la ruta del .ics (servidor) y la tarjeta (los dos lados).
 * Las horas salen de hora-puebla.ts: nunca la zona horaria del equipo.
 */
import type { AsistenteDeEvento, DetalleEvento, FilaEvento } from "../tipos";
import type { EventoCalendario } from "./calendario";
import { finDelEvento, formatoFechaHoraPuebla, formatoFechaPuebla, formatoHoraPuebla, partesEnPuebla } from "./hora-puebla";

const ORIGEN_PUBLICO = process.env.NEXT_PUBLIC_SITE_URL ?? "https://vicinomarket.com";

/** Columnas que la base puede dar NULL aunque database.types.ts diga que no. */
type CampoNulo =
  | "termina_at"
  | "lugar_direccion"
  | "lugar_lat"
  | "lugar_lng"
  | "foto_path"
  | "cupo"
  | "cancelado_at"
  | "post_id";

type ConNulos<T, K extends keyof T> = Omit<T, K> & { [P in K]: T[P] | null };

/** Fila de eventos_de_comunidad (o eventos_de_publicaciones) con sus NULL reales. */
export type EventoLeido = ConNulos<FilaEvento, CampoNulo>;

/** Fila de detalle_evento con sus NULL reales. */
export type DetalleEventoLeido = ConNulos<DetalleEvento, CampoNulo>;

/** La fila con la foto ya firmada en el servidor (null si no hay o no se pudo firmar). */
export type EventoConFoto = EventoLeido & { foto_url?: string | null };

/** Fila de asistentes_de_evento: la foto del perfil puede ser NULL. */
export type AsistenteLeido = ConNulos<AsistenteDeEvento, "foto">;

export interface EstadoEvento {
  cancelado: boolean;
  /** Termino: su hora de fin, o 4 h despues del inicio (comunidad_evento_fin). */
  terminado: boolean;
  /** Con cupo y sin lugares; quien ya va puede seguir desmarcandose. */
  lleno: boolean;
}

const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"] as const;
const RUTA_EVENTO_RE = /^\/comunidades\/[^/]+\/eventos\/[^/]+$/;

function esNumero(valor: unknown): valor is number {
  return typeof valor === "number" && Number.isFinite(valor);
}

function esTexto(valor: unknown): valor is string {
  return typeof valor === "string" && valor.length > 0;
}

type CamposDeEstado = Pick<EventoLeido, "inicia_at" | "termina_at" | "cancelado_at" | "cupo" | "asistentes_count">;

export function estadoDelEvento(evento: CamposDeEstado, ahora: Date): EstadoEvento {
  const fin = Date.parse(finDelEventoSeguro(evento.inicia_at, evento.termina_at) ?? "");
  const asistentes = esNumero(evento.asistentes_count) ? evento.asistentes_count : 0;
  return {
    cancelado: esTexto(evento.cancelado_at),
    // Igual que la base: termino si su fin ya quedo atras (fin < now()).
    terminado: !Number.isNaN(fin) && fin < ahora.getTime(),
    lleno: esNumero(evento.cupo) && asistentes >= evento.cupo,
  };
}

/**
 * El evento de "Proximo evento": el primero que no esta cancelado, en el orden
 * en que llegan (eventos_de_comunidad los da por inicio ascendente, cancelados
 * incluidos). La misma fila, sin copiarla; null si no queda ninguno.
 */
export function primerEventoSinCancelar<T extends Pick<EventoLeido, "cancelado_at">>(eventos: readonly T[]): T | null {
  return eventos.find((evento) => !esTexto(evento.cancelado_at)) ?? null;
}

function finDelEventoSeguro(iniciaAt: string, terminaAt: string | null): string | null {
  try {
    return finDelEvento(iniciaAt, esTexto(terminaAt) ? terminaAt : null);
  } catch {
    return null;
  }
}

export function textoCupo(asistentes: number, cupo: number | null): string {
  if (!esNumero(cupo)) return asistentes === 1 ? "1 persona va" : `${asistentes} personas van`;
  if (asistentes >= cupo) return cupo === 1 ? "Cupo lleno (1 lugar)" : `Cupo lleno (${cupo} lugares)`;
  return `${asistentes} de ${cupo} lugares ocupados`;
}

/**
 * "24/12/2026, 7:30 p.m.", con el fin si lo hay: solo la hora si es el mismo
 * dia de Puebla, fecha y hora si no. Sin hora de fin no se inventa una.
 * Una fecha ilegible da "" (la fila se oculta) en vez de romper la pagina.
 */
export function textoHorario(iniciaAt: string, terminaAt: string | null): string {
  let inicio: string;
  try {
    inicio = formatoFechaHoraPuebla(iniciaAt);
  } catch {
    return "";
  }
  if (!esTexto(terminaAt)) return inicio;
  try {
    const mismoDia = formatoFechaPuebla(terminaAt) === formatoFechaPuebla(iniciaAt);
    return `${inicio} – ${mismoDia ? formatoHoraPuebla(terminaAt) : formatoFechaHoraPuebla(terminaAt)}`;
  } catch {
    return inicio;
  }
}

/** Dia y mes de Puebla para el cuadro de fecha de la tarjeta ("24", "dic"). */
export function fechaCorta(iso: string): { dia: string; mes: string } | null {
  try {
    const [, mes, dia] = partesEnPuebla(iso).fecha.split("-");
    const nombre = MESES[Number(mes) - 1];
    return nombre && dia ? { dia: String(Number(dia)), mes: nombre } : null;
  } catch {
    return null;
  }
}

export function rutaEvento(communityId: string, eventId: string): string {
  return `/comunidades/${encodeURIComponent(communityId)}/eventos/${encodeURIComponent(eventId)}`;
}

interface DatosParaCompartir {
  titulo: string;
  comunidadNombre: string;
  horario: string;
  lugarNombre: string;
}

/** "Titulo (Comunidad) — horario · lugar", sin la direccion: navigator.share la recibe aparte. */
export function resumenEvento(datos: DatosParaCompartir): string {
  const titulo = datos.titulo.trim();
  const comunidad = datos.comunidadNombre.trim();
  const detalles = [datos.horario.trim(), datos.lugarNombre.trim()].filter(Boolean).join(" · ");
  const encabezado = comunidad ? `${titulo} (${comunidad})` : titulo;
  return detalles ? `${encabezado} — ${detalles}` : encabezado;
}

/** El resumen con la direccion debajo, para lo que solo lleva texto (WhatsApp). */
export function textoCompartirEvento(datos: DatosParaCompartir & { url: string }): string {
  return `${resumenEvento(datos)}\n${datos.url}`;
}

/** URL absoluta del evento, la que viaja dentro del .ics y del enlace de Google. */
export function urlPublicaEvento(communityId: string, eventId: string): string {
  return new URL(rutaEvento(communityId, eventId), ORIGEN_PUBLICO).href;
}

/**
 * Ruta RELATIVA del .ics a partir de la URL del evento: el archivo se pide al
 * origen donde esta la sesion (un preview, localhost), no a ORIGEN_PUBLICO.
 */
export function rutaIcs(urlEvento: string): string | null {
  try {
    const ruta = new URL(urlEvento).pathname;
    return RUTA_EVENTO_RE.test(ruta) ? `${ruta}/calendario` : null;
  } catch {
    return null;
  }
}

type CamposDeCalendario = Pick<
  EventoLeido,
  | "id"
  | "titulo"
  | "descripcion"
  | "inicia_at"
  | "termina_at"
  | "lugar_nombre"
  | "lugar_direccion"
  | "lugar_lat"
  | "lugar_lng"
  | "cancelado_at"
>;

export function aEventoCalendario(evento: CamposDeCalendario, url: string): EventoCalendario {
  // Las dos coordenadas o ninguna: media coordenada no es un punto.
  const conPunto = esNumero(evento.lugar_lat) && esNumero(evento.lugar_lng);
  return {
    id: evento.id,
    titulo: evento.titulo,
    descripcion: typeof evento.descripcion === "string" ? evento.descripcion : "",
    iniciaAt: evento.inicia_at,
    terminaAt: esTexto(evento.termina_at) ? evento.termina_at : null,
    lugarNombre: evento.lugar_nombre,
    lugarDireccion: esTexto(evento.lugar_direccion) ? evento.lugar_direccion : null,
    lat: conPunto ? evento.lugar_lat : null,
    lng: conPunto ? evento.lugar_lng : null,
    url,
    cancelado: esTexto(evento.cancelado_at),
  };
}
