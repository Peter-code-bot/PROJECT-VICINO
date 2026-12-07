/**
 * pasoDeCarga: cuando vuelve a leer la bandeja la lista de una cuenta dormida.
 * Una `revision` (un cambio en la base de esa cuenta, o la app que vuelve a
 * primer plano) no reinicia la carga en vuelo ni el intento: marca la cuenta
 * para leer otra vez cuando la carga acabe. El intento vuelve a 0 solo con ok.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { RETRASOS_REINTENTO_MS } from "@/lib/cuentas/llavero";
import { PRIMERA_CARGA, pasoDeCarga, type AccionDeCarga, type CicloDeCarga, type EventoDeCarga } from "./ciclo-de-carga";
import type { EstadoLista } from "./cargar-lista-de-cuenta";

const REVISION: EventoDeCarga = { tipo: "revision" };
const REINTENTO: EventoDeCarga = { tipo: "reintento" };
const OK: EventoDeCarga = { tipo: "terminada", estado: { estado: "ok", chats: [] } };
const NADA: AccionDeCarga = { tipo: "nada" };

function terminada(estado: EstadoLista): EventoDeCarga {
  return { tipo: "terminada", estado };
}

/** La espera que cargarListaDeCuenta da a un fallo con ese intento: 30 s, 1, 2 y 5 min. */
function fallo(intento: number): EventoDeCarga {
  const paso = Math.min(intento, RETRASOS_REINTENTO_MS.length - 1);
  return terminada({ estado: "reintentando", dentroDeMs: RETRASOS_REINTENTO_MS[paso]! });
}

/** Aplica los eventos en orden desde `ciclo` y devuelve las acciones que pidieron y el ciclo final. */
function correr(ciclo: CicloDeCarga, eventos: readonly EventoDeCarga[]): { acciones: AccionDeCarga[]; ciclo: CicloDeCarga } {
  const acciones: AccionDeCarga[] = [];
  let actual = ciclo;
  for (const evento of eventos) {
    const paso = pasoDeCarga(actual, evento);
    acciones.push(paso.accion);
    actual = paso.ciclo;
  }
  return { acciones, ciclo: actual };
}

const CARGANDO = PRIMERA_CARGA.ciclo;

test("al montar se carga una vez, con intento 0", () => {
  assert.deepEqual(PRIMERA_CARGA.accion, { tipo: "cargar", intento: 0 });
  assert.deepEqual(PRIMERA_CARGA.ciclo, { cargando: true, recargar: false, esperando: false, intento: 0 });
});

test("una revision durante la carga no la reinicia: marca la cuenta para leer otra vez", () => {
  const paso = pasoDeCarga({ ...CARGANDO, intento: 2 }, REVISION);
  assert.deepEqual(paso.accion, NADA);
  assert.deepEqual(paso.ciclo, { cargando: true, recargar: true, esperando: false, intento: 2 });
});

test("con revisiones mas rapidas que la carga, la carga acaba y se lee una sola vez mas", () => {
  const { acciones, ciclo } = correr(CARGANDO, [REVISION, REVISION, REVISION, OK, OK]);
  assert.deepEqual(acciones, [NADA, NADA, NADA, { tipo: "cargar", intento: 0 }, NADA]);
  assert.deepEqual(ciclo, { cargando: false, recargar: false, esperando: false, intento: 0 });
});

test("el intento vuelve a 0 solo con ok", () => {
  assert.equal(pasoDeCarga({ ...CARGANDO, intento: 3 }, OK).ciclo.intento, 0);
  assert.equal(pasoDeCarga({ ...CARGANDO, intento: 3 }, fallo(3)).ciclo.intento, 4);
  assert.equal(pasoDeCarga({ ...CARGANDO, intento: 3 }, terminada({ estado: "vencida" })).ciclo.intento, 3);
  assert.equal(pasoDeCarga({ ...CARGANDO, intento: 3 }, terminada({ estado: "fuera" })).ciclo.intento, 3);
});

test("una carga que falla espera su reintento; la revision marcada la cubre ese reintento", () => {
  const paso = pasoDeCarga({ ...CARGANDO, recargar: true, intento: 1 }, fallo(1));
  assert.deepEqual(paso.accion, { tipo: "esperar", ms: RETRASOS_REINTENTO_MS[1] });
  assert.deepEqual(paso.ciclo, { cargando: false, recargar: false, esperando: true, intento: 2 });
  assert.deepEqual(pasoDeCarga(paso.ciclo, REINTENTO), {
    accion: { tipo: "cargar", intento: 2 },
    ciclo: { cargando: true, recargar: false, esperando: false, intento: 2 },
  });
});

test("en una caida la espera crece aunque lleguen revisiones: 30 s, 1, 2 y 5 min", () => {
  const { acciones } = correr(CARGANDO, [
    fallo(0),
    REVISION,
    REINTENTO,
    REVISION,
    fallo(1),
    REVISION,
    REVISION,
    REINTENTO,
    fallo(2),
    REINTENTO,
    REVISION,
    fallo(3),
  ]);
  const esperas = acciones.flatMap((accion) => (accion.tipo === "esperar" ? [accion.ms] : []));
  assert.deepEqual(esperas, [30_000, 60_000, 120_000, 300_000]);
  // Ninguna revision pidio una carga: solo los reintentos.
  assert.deepEqual(
    acciones.filter((accion) => accion.tipo === "cargar"),
    [{ tipo: "cargar", intento: 1 }, { tipo: "cargar", intento: 2 }, { tipo: "cargar", intento: 3 }],
  );
});

test("sin carga en vuelo ni reintento pendiente, una revision carga con el intento que lleva", () => {
  const trasOk = pasoDeCarga(CARGANDO, OK).ciclo;
  assert.deepEqual(pasoDeCarga(trasOk, REVISION).accion, { tipo: "cargar", intento: 0 });
  const trasVencida = pasoDeCarga({ ...CARGANDO, intento: 2 }, terminada({ estado: "vencida" })).ciclo;
  assert.deepEqual(pasoDeCarga(trasVencida, REVISION), {
    accion: { tipo: "cargar", intento: 2 },
    ciclo: { cargando: true, recargar: false, esperando: false, intento: 2 },
  });
});

test("vencida o fuera: ni reintento ni la recarga marcada", () => {
  for (const estado of [{ estado: "vencida" }, { estado: "fuera" }] as const) {
    const paso = pasoDeCarga({ ...CARGANDO, recargar: true }, terminada(estado));
    assert.deepEqual(paso.accion, NADA, estado.estado);
    assert.deepEqual(paso.ciclo, { cargando: false, recargar: false, esperando: false, intento: 0 }, estado.estado);
  }
});

test("un fin de carga o un reintento que no se esperaban no cambian nada", () => {
  const quieto: CicloDeCarga = { cargando: false, recargar: false, esperando: false, intento: 1 };
  assert.deepEqual(pasoDeCarga(quieto, OK), { ciclo: quieto, accion: NADA });
  assert.deepEqual(pasoDeCarga(quieto, REINTENTO), { ciclo: quieto, accion: NADA });
  // Con un reintento programado, el fin de una carga que ya no esta en vuelo tampoco.
  const esperando: CicloDeCarga = { ...quieto, esperando: true };
  assert.deepEqual(pasoDeCarga(esperando, OK), { ciclo: esperando, accion: NADA });
});
