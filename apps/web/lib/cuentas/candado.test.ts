import { test } from "node:test";
import assert from "node:assert/strict";
import { crearCandado, nombreDeCandado, type GestorDeCandados } from "./candado";

const pausa = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function sinLocks(): { candado: ReturnType<typeof crearCandado>; avisos: () => number } {
  let avisos = 0;
  const candado = crearCandado({ locks: () => null, avisarSinLocks: () => { avisos += 1; } });
  return { candado, avisos: () => avisos };
}

test("dos tareas de la misma cuenta no se solapan", async () => {
  const { candado } = sinLocks();
  const registro: string[] = [];
  const a1 = candado("A", async () => { registro.push("A1:entra"); await pausa(20); registro.push("A1:sale"); });
  const a2 = candado("A", async () => { registro.push("A2:entra"); await pausa(5); registro.push("A2:sale"); });
  await Promise.all([a1, a2]);
  assert.deepEqual(registro, ["A1:entra", "A1:sale", "A2:entra", "A2:sale"]);
});

test("cuentas distintas no se esperan", async () => {
  const { candado } = sinLocks();
  let soltarA: () => void = () => {};
  const detenidaA = new Promise<void>((r) => { soltarA = r; });
  const a = candado("A", () => detenidaA);
  let bTermino = false;
  await candado("B", async () => { bTermino = true; });
  assert.equal(bTermino, true);
  soltarA();
  await a;
});

test("sin navigator.locks usa el mutex y avisa una sola vez", async () => {
  const { candado, avisos } = sinLocks();
  await candado("A", async () => 1);
  await candado("A", async () => 2);
  await candado("B", async () => 3);
  assert.equal(avisos(), 1);
});

test("si la tarea falla, el candado se suelta y el error llega a quien llama", async () => {
  const { candado } = sinLocks();
  await assert.rejects(candado("A", async () => { throw new Error("boom"); }), /boom/);
  assert.equal(await candado("A", async () => "ok"), "ok");
});

test("con navigator.locks pide vicino-cuenta:<id> en modo exclusivo", async () => {
  const pedidos: Array<[string, string]> = [];
  const gestor: GestorDeCandados = {
    request(nombre, opciones, tarea) {
      pedidos.push([nombre, opciones.mode]);
      return tarea();
    },
  };
  let avisos = 0;
  const candado = crearCandado({ locks: () => gestor, avisarSinLocks: () => { avisos += 1; } });
  const r = await candado("u1", async () => 42);
  assert.equal(r, 42);
  assert.deepEqual(pedidos, [["vicino-cuenta:u1", "exclusive"]]);
  assert.equal(nombreDeCandado("u1"), "vicino-cuenta:u1");
  assert.equal(avisos, 0);
});
