/**
 * Lo que el formulario de un evento deriva sin React: los valores con que
 * abre (de la fila, en hora de Puebla) y los campos que se validan con
 * crearEventoSchema o editarEventoSchema. Funciones puras, sin "use client"
 * ni "server-only": las prueba node --test.
 *
 * La foto no pasa por aqui: la sube el formulario y su ruta se suma despues.
 */
import { EVENTO_DIRECCION_MAX, PUBLIC_LOCATION_FALLBACK } from "@vicino/shared";
import { aUtcDesdePuebla, partesEnPuebla } from "./hora-puebla";
import type { EventoLeido } from "./vista-evento";

/** Lo que la persona ve y escribe. Fecha "YYYY-MM-DD" y hora "HH:MM" de Puebla. */
export interface ValoresEvento {
  titulo: string;
  descripcion: string;
  fechaInicio: string;
  horaInicio: string;
  conFin: boolean;
  fechaFin: string;
  horaFin: string;
  lugarNombre: string;
  /** "" = sin direccion (el validador la vuelve null). */
  lugarDireccion: string;
  lat: number | null;
  lng: number | null;
  /** Solo digitos; "" = sin cupo. */
  cupo: string;
}

/** Los campos del validador, menos el id y la foto. */
export interface CamposEvento {
  titulo: string;
  descripcion: string;
  inicio: string;
  fin: string | null;
  lugarNombre: string;
  lugarDireccion: string;
  lat: number | null;
  lng: number | null;
  cupo: number | null;
}

type CamposDeFormulario = Pick<
  EventoLeido,
  | "titulo"
  | "descripcion"
  | "inicia_at"
  | "termina_at"
  | "lugar_nombre"
  | "lugar_direccion"
  | "lugar_lat"
  | "lugar_lng"
  | "cupo"
>;

/** Las horas que ya tiene el evento, para no reescribirlas si no cambian. */
type HorasOriginales = Pick<EventoLeido, "inicia_at" | "termina_at">;

function esNumero(valor: unknown): valor is number {
  return typeof valor === "number" && Number.isFinite(valor);
}

/** Fecha y hora de Puebla; vacias si la base mandara algo ilegible. */
function partesSeguras(iso: string | null): { fecha: string; hora: string } {
  if (!iso) return { fecha: "", hora: "" };
  try {
    return partesEnPuebla(iso);
  } catch {
    return { fecha: "", hora: "" };
  }
}

/** Sin evento, un formulario vacio; con evento, todo lo que ya tiene. */
export function valoresIniciales(evento?: CamposDeFormulario): ValoresEvento {
  if (!evento) {
    return {
      titulo: "",
      descripcion: "",
      fechaInicio: "",
      horaInicio: "",
      conFin: false,
      fechaFin: "",
      horaFin: "",
      lugarNombre: "",
      lugarDireccion: "",
      lat: null,
      lng: null,
      cupo: "",
    };
  }
  const inicio = partesSeguras(evento.inicia_at);
  const fin = partesSeguras(evento.termina_at);
  // Las dos coordenadas o ninguna: media coordenada no es un punto.
  const conPunto = esNumero(evento.lugar_lat) && esNumero(evento.lugar_lng);
  return {
    titulo: evento.titulo,
    descripcion: typeof evento.descripcion === "string" ? evento.descripcion : "",
    fechaInicio: inicio.fecha,
    horaInicio: inicio.hora,
    conFin: typeof evento.termina_at === "string" && evento.termina_at.length > 0,
    fechaFin: fin.fecha,
    horaFin: fin.hora,
    lugarNombre: evento.lugar_nombre,
    lugarDireccion: evento.lugar_direccion ?? "",
    lat: conPunto ? evento.lugar_lat : null,
    lng: conPunto ? evento.lugar_lng : null,
    cupo: esNumero(evento.cupo) ? String(evento.cupo) : "",
  };
}

/**
 * El instante que se manda. Si la fecha y la hora siguen siendo las del
 * evento, vuelve la cadena ORIGINAL tal como la dio la base: la RPC solo exige
 * un inicio futuro cuando el inicio cambia, y una cadena rehecha perderia los
 * segundos y los microsegundos y contaria como cambio. Si cambiaron, se arma
 * desde la hora de Puebla. Lanza RangeError si la fecha o la hora no valen.
 */
export function instanteParaEnviar(fecha: string, hora: string, original: string | null): string {
  if (original) {
    const actual = partesSeguras(original);
    if (actual.fecha !== "" && actual.fecha === fecha && actual.hora === hora) return original;
  }
  return aUtcDesdePuebla(fecha, hora);
}

function instanteOError(
  fecha: string,
  hora: string,
  original: string | null,
  mensajes: { falta: string; invalido: string },
): { ok: true; valor: string } | { ok: false; error: string } {
  if (fecha === "" || hora === "") return { ok: false, error: mensajes.falta };
  try {
    return { ok: true, valor: instanteParaEnviar(fecha, hora, original) };
  } catch {
    return { ok: false, error: mensajes.invalido };
  }
}

/**
 * Los campos para el validador: inicio y fin ya como instantes, el cupo como
 * numero. Lo demas va tal cual se escribio (el validador recorta). `original`
 * es null al crear.
 */
export function camposParaEnviar(
  valores: ValoresEvento,
  original: HorasOriginales | null,
): { ok: true; campos: CamposEvento } | { ok: false; error: string } {
  const inicio = instanteOError(valores.fechaInicio, valores.horaInicio, original?.inicia_at ?? null, {
    falta: "Elige la fecha y la hora de inicio.",
    invalido: "La fecha de inicio no es válida.",
  });
  if (!inicio.ok) return inicio;

  let fin: string | null = null;
  if (valores.conFin) {
    const r = instanteOError(valores.fechaFin, valores.horaFin, original?.termina_at ?? null, {
      falta: "Elige la fecha y la hora de fin, o quita el fin.",
      invalido: "La fecha de fin no es válida.",
    });
    if (!r.ok) return r;
    fin = r.valor;
  }

  return {
    ok: true,
    campos: {
      titulo: valores.titulo,
      descripcion: valores.descripcion,
      inicio: inicio.valor,
      fin,
      lugarNombre: valores.lugarNombre,
      lugarDireccion: valores.lugarDireccion,
      lat: valores.lat,
      lng: valores.lng,
      cupo: valores.cupo === "" ? null : Number(valores.cupo),
    },
  };
}

/**
 * La direccion que trae el buscador de lugares, recortada al tope de la base.
 * null si no es una direccion: la etiqueta generica que pone el mapa mientras
 * busca la de verdad (o cuando no la encuentra).
 */
export function direccionDelBuscador(etiqueta: string): string | null {
  const limpia = etiqueta.trim();
  if (limpia === "" || limpia === PUBLIC_LOCATION_FALLBACK) return null;
  return limpia.slice(0, EVENTO_DIRECCION_MAX);
}

/** Un punto que manda el mapa. */
export interface PuntoDelMapa {
  lat: number;
  lng: number;
  /** null mientras el mapa la busca, y si no la encuentra. */
  direccion: string | null;
}

/** Lo que el formulario recuerda del ultimo punto que mando el mapa. */
export interface UltimoPunto {
  /** null si no hay punto: al abrir, y despues de quitar la ubicacion. */
  lat: number | null;
  lng: number | null;
  /** La direccion que el mapa puso en el campo; null si no puso ninguna. */
  direccion: string | null;
  /** Si el campo se cambio a mano despues de ese punto. */
  escritaDespues: boolean;
  /** Si el ultimo aviso llego sin direccion: el mapa vuelve a avisar del mismo punto si la encuentra. */
  buscando: boolean;
}

export const SIN_PUNTO: UltimoPunto = {
  lat: null,
  lng: null,
  direccion: null,
  escritaDespues: false,
  buscando: false,
};

/**
 * El mapa contesta tarde sobre un punto, y el campo se cambio a mano despues de moverlo ahi. Si el aviso anterior ya
 * traia direccion no es una respuesta que llega tarde: se volvio a elegir el mismo lugar.
 */
function yaSeEscribio(antes: UltimoPunto, punto: PuntoDelMapa): boolean {
  return antes.buscando && antes.escritaDespues && antes.lat === punto.lat && antes.lng === punto.lng;
}

/**
 * Lo que queda en el campo de la direccion cuando el mapa manda un punto. Lo
 * que se escribio despues de moverlo se queda: la direccion que el mapa
 * encuentra tarde para ese mismo punto no lo reemplaza. Por lo demas, la que da
 * el mapa reemplaza a la que habia. Si no da ninguna, se vacia solo la que puso
 * el mapa y nadie ha tocado, porque es la de otro punto: lo escrito o corregido
 * a mano se queda.
 */
export function direccionTrasMoverElPunto(actual: string, antes: UltimoPunto, punto: PuntoDelMapa): string {
  if (yaSeEscribio(antes, punto)) return actual;
  if (punto.direccion !== null) return punto.direccion;
  return actual === antes.direccion ? "" : actual;
}

/**
 * Lo que el formulario recuerda de ese punto para el siguiente aviso. Una
 * direccion que no entro en el campo no cuenta como puesta por el mapa: lo que
 * hay es lo escrito a mano, aunque diga lo mismo.
 */
export function recordarPunto(antes: UltimoPunto, punto: PuntoDelMapa): UltimoPunto {
  const escritaDespues = yaSeEscribio(antes, punto);
  return {
    ...punto,
    direccion: escritaDespues ? null : punto.direccion,
    escritaDespues,
    buscando: punto.direccion === null,
  };
}
