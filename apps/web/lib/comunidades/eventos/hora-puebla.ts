// Hora de Puebla: UTC-6 todo el ano (sin horario de verano). Solo Date.UTC y
// getters UTC con desfase fijo: nunca la zona horaria del equipo.
const DESFASE_PUEBLA_H = 6;
const MS_HORA = 3_600_000;
const FIN_POR_DEFECTO_MS = 4 * MS_HORA;

const FECHA_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const HORA_RE = /^(\d{2}):(\d{2})$/;

const dos = (n: number): string => String(n).padStart(2, "0");

/** "YYYY-MM-DD" + "HH:MM" (hora de Puebla) -> ISO UTC. Lanza si no es valido. */
export function aUtcDesdePuebla(fecha: string, hora: string): string {
  const f = FECHA_RE.exec(fecha);
  const h = HORA_RE.exec(hora);
  if (!f || !h) throw new RangeError("Fecha u hora invalida.");
  const [anio, mes, dia] = [Number(f[1]), Number(f[2]), Number(f[3])];
  const [hh, mm] = [Number(h[1]), Number(h[2])];
  if (hh > 23 || mm > 59) throw new RangeError("Fecha u hora invalida.");
  const ms = Date.UTC(anio, mes - 1, dia, hh + DESFASE_PUEBLA_H, mm);
  const d = new Date(ms);
  // Date.UTC desborda (31 de febrero): se detecta comparando contra Puebla.
  const p = partesEnPuebla(d.toISOString());
  if (p.fecha !== fecha || p.hora !== hora) throw new RangeError("Fecha u hora invalida.");
  return d.toISOString();
}

function aPuebla(iso: string): Date {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new RangeError("Fecha invalida.");
  return new Date(ms - DESFASE_PUEBLA_H * MS_HORA);
}

export function partesEnPuebla(iso: string): { fecha: string; hora: string } {
  const d = aPuebla(iso);
  return {
    fecha: `${d.getUTCFullYear()}-${dos(d.getUTCMonth() + 1)}-${dos(d.getUTCDate())}`,
    hora: `${dos(d.getUTCHours())}:${dos(d.getUTCMinutes())}`,
  };
}

/** El dia que sigue a "YYYY-MM-DD". */
export function diaSiguiente(fecha: string): string {
  return new Date(Date.parse(`${fecha}T00:00:00Z`) + 24 * MS_HORA).toISOString().slice(0, 10);
}

/** El dia que va antes de "YYYY-MM-DD". */
export function diaAnterior(fecha: string): string {
  return new Date(Date.parse(`${fecha}T00:00:00Z`) - 24 * MS_HORA).toISOString().slice(0, 10);
}

export function formatoFechaPuebla(iso: string): string {
  const d = aPuebla(iso);
  return `${dos(d.getUTCDate())}/${dos(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
}

export function formatoHoraPuebla(iso: string): string {
  const d = aPuebla(iso);
  const h = d.getUTCHours();
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${dos(d.getUTCMinutes())} ${h < 12 ? "a.m." : "p.m."}`;
}

/** Igual al to_char de los avisos: "24/12/2026, 7:30 p.m.". */
export function formatoFechaHoraPuebla(iso: string): string {
  return `${formatoFechaPuebla(iso)}, ${formatoHoraPuebla(iso)}`;
}

/** Fin del evento: su hora de fin, o 4 h despues del inicio. */
export function finDelEvento(iniciaAt: string, terminaAt: string | null): string {
  if (terminaAt) return new Date(Date.parse(terminaAt)).toISOString();
  return new Date(Date.parse(iniciaAt) + FIN_POR_DEFECTO_MS).toISOString();
}
