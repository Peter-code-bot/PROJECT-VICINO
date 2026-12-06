import { test } from "node:test";
import assert from "node:assert/strict";
import { EsperaDeCandadoAgotada, crearCandado, nombreDeCandado, type GestorDeCandados } from "./candado";

const pausa = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Lo que tarde `promesa`, o "sigue esperando" si pasa de `ms`: una espera sin tope no cuelga la prueba. */
function aTiempo<T>(promesa: Promise<T>, ms = 500): Promise<T | "sigue esperando"> {
  let reloj: ReturnType<typeof setTimeout> | undefined;
  const plazo = new Promise<"sigue esperando">((r) => {
    reloj = setTimeout(() => r("sigue esperando"), ms);
  });
  return Promise.race([promesa, plazo]).finally(() => clearTimeout(reloj));
}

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

test("sin navigator.locks, con tope: quien no lo consigue a tiempo rechaza, su tarea nunca corre y la cola sigue", async () => {
  const { candado } = sinLocks();
  const registro: string[] = [];
  let soltarA: () => void = () => {};
  const detenidaA = new Promise<void>((r) => { soltarA = r; });
  const a1 = candado("A", async () => { registro.push("A1:entra"); await detenidaA; registro.push("A1:sale"); });
  const tardia = candado("A", async () => { registro.push("A2:corrio"); }, { esperaMaxMs: 20 });
  const a3 = candado("A", async () => { registro.push("A3:entra"); });

  const error = await aTiempo(tardia.then(() => null, (e: unknown) => e));
  assert.ok(error instanceof EsperaDeCandadoAgotada, `rechazo esperado, llego: ${String(error)}`);
  soltarA();
  await Promise.all([a1, a3]);
  // La que se rindio no corre cuando le llega el turno, y la siguiente no se queda detras de ella.
  assert.deepEqual(registro, ["A1:entra", "A1:sale", "A3:entra"]);
});

test("sin navigator.locks, con tope: concedido a tiempo, la tarea corre entera aunque dure mas que el tope", async () => {
  const { candado } = sinLocks();
  assert.equal(await candado("A", async () => { await pausa(40); return "entera"; }, { esperaMaxMs: 10 }), "entera");
  // Tras otra tarea mas corta que el tope, tambien.
  const registro: string[] = [];
  const a1 = candado("A", async () => { await pausa(10); registro.push("A1"); });
  const a2 = candado("A", async () => { registro.push("A2"); return 2; }, { esperaMaxMs: 300 });
  assert.equal(await a2, 2);
  await a1;
  assert.deepEqual(registro, ["A1", "A2"]);
});

/** Un navigator.locks con el candado tomado por otra pestaña: nunca lo concede y, al abortar, rechaza con AbortError. */
function locksRetenido(): { gestor: GestorDeCandados; senales: Array<AbortSignal | undefined> } {
  const senales: Array<AbortSignal | undefined> = [];
  const gestor: GestorDeCandados = {
    request(_nombre, opciones) {
      senales.push(opciones.signal);
      return new Promise((_, rechazar) => {
        opciones.signal?.addEventListener("abort", () => rechazar(new DOMException("The request was aborted.", "AbortError")), { once: true });
      });
    },
  };
  return { gestor, senales };
}

test("con navigator.locks y tope: pide con señal; agotada la espera, rechaza con EsperaDeCandadoAgotada y la tarea no corre", async () => {
  const { gestor, senales } = locksRetenido();
  const candado = crearCandado({ locks: () => gestor, avisarSinLocks: () => {} });
  let corrio = false;
  const error = await aTiempo(candado("u1", async () => { corrio = true; }, { esperaMaxMs: 20 }).then(() => null, (e: unknown) => e));
  assert.ok(error instanceof EsperaDeCandadoAgotada, `rechazo esperado, llego: ${String(error)}`);
  assert.equal(corrio, false);
  assert.equal(senales.length, 1);
  // La señal abortada saca la peticion de la cola de navigator.locks: la tarea ya no corre nunca.
  assert.equal(senales[0]?.aborted, true);
});

test("con navigator.locks: sin tope no hay señal; concedido a tiempo, la señal ya no aborta; otro rechazo pasa tal cual", async () => {
  const senales: Array<AbortSignal | undefined> = [];
  const concede: GestorDeCandados = {
    request(_nombre, opciones, tarea) {
      senales.push(opciones.signal);
      return tarea();
    },
  };
  const candado = crearCandado({ locks: () => concede, avisarSinLocks: () => {} });
  assert.equal(await candado("u1", async () => 1), 1);
  assert.equal(senales[0], undefined);
  assert.equal(await candado("u1", async () => { await pausa(40); return 2; }, { esperaMaxMs: 10 }), 2);
  assert.equal(senales[1]?.aborted, false);

  const inactivo = new DOMException("documento inactivo", "InvalidStateError");
  const rechaza: GestorDeCandados = { request: () => Promise.reject(inactivo) };
  const otro = crearCandado({ locks: () => rechaza, avisarSinLocks: () => {} });
  await assert.rejects(otro("u1", async () => 3, { esperaMaxMs: 1_000 }), (e: unknown) => e === inactivo);
});
