/**
 * Cuando vuelve a leer la bandeja de /chat la lista de una cuenta dormida
 * (CargaDeDormida en components/chat/bandeja-unificada.tsx). Sin React, para
 * probarlo con node:test.
 *
 * Una `revision` (un cambio en la base de esa cuenta, o la app que vuelve a
 * primer plano) no reinicia la carga en vuelo ni el intento:
 *   - con una carga en vuelo, marca la cuenta para leer otra vez cuando acabe;
 *     asi una racha de revisiones no deja la carga sin terminar nunca;
 *   - con un reintento programado no hace nada: ese reintento ya vuelve a leer,
 *     y en una caida la espera sigue creciendo (30 s, 1, 2 y 5 min) en vez de
 *     volver a 30 s con cada revision;
 *   - sin nada de eso, carga ya.
 * El intento vuelve a 0 solo con ok. Con `vencida` o `fuera` la cuenta no
 * aporta filas: ni reintento ni la lectura marcada.
 */
import type { EstadoLista } from "./cargar-lista-de-cuenta";

export interface CicloDeCarga {
  /** Hay una carga en vuelo. */
  readonly cargando: boolean;
  /** Llego una revision durante la carga: al terminar se vuelve a leer. */
  readonly recargar: boolean;
  /** Hay un reintento programado. */
  readonly esperando: boolean;
  /** Los fallos seguidos: elige la espera del siguiente reintento. */
  readonly intento: number;
}

export type EventoDeCarga =
  | { tipo: "revision" }
  /** La carga en vuelo contesto. */
  | { tipo: "terminada"; estado: EstadoLista }
  /** Se cumplio la espera del reintento programado. */
  | { tipo: "reintento" };

export type AccionDeCarga = { tipo: "cargar"; intento: number } | { tipo: "esperar"; ms: number } | { tipo: "nada" };

export interface PasoDeCarga {
  ciclo: CicloDeCarga;
  accion: AccionDeCarga;
}

const NADA: AccionDeCarga = { tipo: "nada" };
const QUIETO: CicloDeCarga = { cargando: false, recargar: false, esperando: false, intento: 0 };

/** Al montar: la primera carga, con intento 0. */
export const PRIMERA_CARGA: PasoDeCarga = {
  ciclo: { ...QUIETO, cargando: true },
  accion: { tipo: "cargar", intento: 0 },
};

function cargarCon(intento: number): PasoDeCarga {
  return { ciclo: { ...QUIETO, cargando: true, intento }, accion: { tipo: "cargar", intento } };
}

export function pasoDeCarga(ciclo: CicloDeCarga, evento: EventoDeCarga): PasoDeCarga {
  switch (evento.tipo) {
    case "revision":
      if (ciclo.cargando) return { ciclo: { ...ciclo, recargar: true }, accion: NADA };
      if (ciclo.esperando) return { ciclo, accion: NADA };
      return cargarCon(ciclo.intento);
    case "reintento":
      return ciclo.esperando ? cargarCon(ciclo.intento) : { ciclo, accion: NADA };
    case "terminada":
      return ciclo.cargando ? alTerminar(ciclo, evento.estado) : { ciclo, accion: NADA };
  }
}

function alTerminar(ciclo: CicloDeCarga, estado: EstadoLista): PasoDeCarga {
  if (estado.estado === "ok") return ciclo.recargar ? cargarCon(0) : { ciclo: QUIETO, accion: NADA };
  if (estado.estado === "reintentando") {
    return {
      ciclo: { ...QUIETO, esperando: true, intento: ciclo.intento + 1 },
      accion: { tipo: "esperar", ms: estado.dentroDeMs },
    };
  }
  return { ciclo: { ...QUIETO, intento: ciclo.intento }, accion: NADA };
}
