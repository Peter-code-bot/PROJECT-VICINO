import { calculateDistanceKm, MEXICO_BBOX } from "./location-search";

/* Logica pura de la regla, sin React ni Supabase: la importan location-search y
   sus pruebas (node --test no resuelve el alias "@/"). El hook vive en cobertura.ts. */

/**
 * Regla de cobertura de VICINO leida de la base (`vicino_cobertura`, clave
 * 'operacion'): la MISMA que aplica `dentro_de_cobertura()` al publicar.
 *
 * Existe porque el buscador de ubicaciones recortaba sugerencias con
 * NEXT_PUBLIC_COVERAGE_RADIUS_KM (200 km desde Puebla por defecto) mientras la
 * base ya operaba en todo Mexico desde el 14-sep: Villahermosa se podia
 * publicar pero no se podia elegir (reporte de Javier, 26-sep). Una variable
 * de build no se entera cuando cambia la base; esto si.
 */
export type ReglaCobertura =
  | { modo: "pais" }
  | { modo: "radio"; centro: { lat: number; lng: number }; radioKm: number };

/** Sin regla legible se deja pasar Mexico entero, como hace la base sin fila. */
export const COBERTURA_PAIS: ReglaCobertura = { modo: "pais" };

type FilaCobertura = {
  modo: string;
  centro_lat: number | null;
  centro_lng: number | null;
  radio_km: number | null;
};

export function reglaDesdeFila(fila: FilaCobertura | null | undefined): ReglaCobertura {
  if (!fila || fila.modo !== "radio") return COBERTURA_PAIS;
  const { centro_lat: lat, centro_lng: lng, radio_km: radioKm } = fila;
  if (lat == null || lng == null || radioKm == null) return COBERTURA_PAIS;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(radioKm) || radioKm <= 0) {
    return COBERTURA_PAIS;
  }
  return { modo: "radio", centro: { lat, lng }, radioKm };
}

/**
 * Si la base dejaria publicar en ese punto: las mismas cuentas que `dentro_de_cobertura()`. Para avisar al poner el
 * punto y no al final, despues de subir las fotos.
 */
export function dentroDeCobertura({ lat, lng }: { lat: number; lng: number }, regla: ReglaCobertura): boolean {
  if (regla.modo === "radio") return calculateDistanceKm(regla.centro.lat, regla.centro.lng, lat, lng) <= regla.radioKm;
  const enLaCaja = lat >= MEXICO_BBOX.minLat && lat <= MEXICO_BBOX.maxLat && lng >= MEXICO_BBOX.minLng && lng <= MEXICO_BBOX.maxLng;
  // La esquina de abajo a la derecha de esa caja es Guatemala y Belice.
  return enLaCaja && !(lat < 17.9 && lng > -91.5);
}
