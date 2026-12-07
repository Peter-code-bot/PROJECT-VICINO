import { finDelEvento } from "./hora-puebla";

export interface EventoCalendario {
  id: string;
  titulo: string;
  descripcion: string;
  iniciaAt: string;
  terminaAt: string | null;
  lugarNombre: string;
  lugarDireccion: string | null;
  lat: number | null;
  lng: number | null;
  url: string;
  cancelado: boolean;
}

const MAX_BYTES_LINEA = 75;
const encoder = new TextEncoder();

/** ISO -> "YYYYMMDDTHHMMSSZ". */
function aFormatoCalendario(iso: string): string {
  return new Date(Date.parse(iso)).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function escaparTexto(texto: string): string {
  return texto
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/** Pliega a 75 bytes por linea (la continuacion lleva un espacio) sin partir un caracter. */
function plegar(linea: string): string {
  const partes: string[] = [];
  let actual = "";
  let bytes = 0;
  for (const caracter of linea) {
    const n = encoder.encode(caracter).length;
    const tope = partes.length === 0 ? MAX_BYTES_LINEA : MAX_BYTES_LINEA - 1;
    if (bytes + n > tope) {
      partes.push(actual);
      actual = "";
      bytes = 0;
    }
    actual += caracter;
    bytes += n;
  }
  partes.push(actual);
  return partes.join("\r\n ");
}

function lugarCompleto(nombre: string, direccion: string | null): string {
  return direccion ? `${nombre}, ${direccion}` : nombre;
}

export function crearIcs(evento: EventoCalendario, ahora: Date): string {
  const fin = finDelEvento(evento.iniciaAt, evento.terminaAt);
  const lineas = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//VICINO//Comunidades//ES",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${evento.id}@vicinomarket.com`,
    `DTSTAMP:${aFormatoCalendario(ahora.toISOString())}`,
    `DTSTART:${aFormatoCalendario(evento.iniciaAt)}`,
    `DTEND:${aFormatoCalendario(fin)}`,
    `SUMMARY:${escaparTexto(evento.titulo)}`,
    `DESCRIPTION:${escaparTexto(`${evento.descripcion}\n\n${evento.url}`)}`,
    `LOCATION:${escaparTexto(lugarCompleto(evento.lugarNombre, evento.lugarDireccion))}`,
  ];
  if (evento.lat !== null && evento.lng !== null) {
    lineas.push(`GEO:${evento.lat};${evento.lng}`);
  }
  lineas.push(
    `URL:${evento.url}`,
    `STATUS:${evento.cancelado ? "CANCELLED" : "CONFIRMED"}`,
    "END:VEVENT",
    "END:VCALENDAR",
  );
  return `${lineas.map(plegar).join("\r\n")}\r\n`;
}

export function enlaceGoogleCalendar(evento: EventoCalendario): string {
  const inicio = aFormatoCalendario(evento.iniciaAt);
  const fin = aFormatoCalendario(finDelEvento(evento.iniciaAt, evento.terminaAt));
  const detalles = `${evento.descripcion}\n\n${evento.url}`;
  return (
    "https://calendar.google.com/calendar/render?action=TEMPLATE" +
    `&text=${encodeURIComponent(evento.titulo)}` +
    `&dates=${inicio}/${fin}` +
    `&details=${encodeURIComponent(detalles)}` +
    `&location=${encodeURIComponent(lugarCompleto(evento.lugarNombre, evento.lugarDireccion))}` +
    "&ctz=America/Mexico_City"
  );
}
