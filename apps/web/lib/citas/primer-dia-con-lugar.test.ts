import assert from "node:assert/strict";
import test from "node:test";
import { diaAnterior, diaSiguiente } from "../comunidades/eventos/hora-puebla";
import { primerDiaConLugar } from "./primer-dia-con-lugar";

/** De hoy a 180 dias, como los da la hoja de agendar. */
const DIAS = Array.from({ length: 181 }, (_, i) => new Date(Date.UTC(2026, 11, 22 + i)).toISOString().slice(0, 10));

/** Busca con todos los dias llenos menos `libres`. Un dia solo se puede dar por revisado si se leyo con sus dos vecinos. */
async function buscar(libres: readonly string[], dias = DIAS) {
  const preguntados: string[][] = [];
  let tanda: string[] = [];
  const dia = await primerDiaConLugar(
    dias,
    async (pedido) => {
      if (tanda.length === 0) queueMicrotask(() => { preguntados.push(tanda); tanda = []; });
      tanda.push(pedido);
      // Lo que contesta get_booked_ranges: el dia pedido, el anterior y el siguiente.
      return [diaAnterior(pedido), pedido, diaSiguiente(pedido)];
    },
    (candidato, leidos) => {
      for (const vecino of [diaAnterior(candidato), candidato, diaSiguiente(candidato)]) {
        assert.ok(leidos.includes(vecino), `${candidato} se reviso sin leer ${vecino}`);
      }
      return libres.includes(candidato);
    },
  );
  return { dia, preguntas: preguntados.map((dias) => dias.length) };
}

test("encuentra el primero, este donde este", async () => {
  for (const i of [0, 1, 2, 3, 28, 29, 30, 31, 59, 60, 90, 150, 179, 180]) {
    assert.equal((await buscar([DIAS[i]!, DIAS[180]!])).dia, DIAS[i], `el dia ${i}`);
  }
});

test("pregunta por tres dias a la vez y se detiene en el mes en que hay lugar", async () => {
  assert.deepEqual((await buscar([DIAS[5]!])).preguntas, [11]);
  assert.deepEqual((await buscar([DIAS[35]!])).preguntas, [11, 11]);
});

test("si no hay ninguno, lo dice despues de verlos todos", async () => {
  const { dia, preguntas } = await buscar([]);
  assert.equal(dia, null);
  assert.deepEqual(preguntas, [11, 11, 11, 11, 11, 11, 1]);
  assert.equal((await buscar([], [])).dia, null);
});

test("no importa cuantos dias sean: el ultimo tambien se lee con sus vecinos", async () => {
  for (const cuantos of [1, 2, 3, 4, 29, 30, 31, 32, 33]) {
    const dias = DIAS.slice(0, cuantos);
    assert.equal((await buscar([dias.at(-1)!], dias)).dia, dias.at(-1), `${cuantos} dias`);
  }
});

test("si una pregunta falla no dice que no hay lugar", async () => {
  let pedidas = 0;
  await assert.rejects(primerDiaConLugar(DIAS, async () => {
    pedidas++;
    if (pedidas === 4) throw new Error("sin red");
    return [];
  }, () => false), /sin red/);
});
