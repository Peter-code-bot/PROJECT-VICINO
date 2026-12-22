import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { EsperaDeCandadoAgotada, crearCandado, gestorDeLocks, nombreDeCandado, type GestorDeCandados, type LocksDelNavegador } from "./candado";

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

test("con navigator.locks: sin tope no hay señal; concedido a tiempo, la señal ya no aborta", async () => {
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
});

test("gestorDeLocks pasa a navigator.locks el nombre, el modo y la tarea, y la señal solo cuando la hay", async () => {
  const pedidos: Array<{ nombre: string; opciones: { mode: "exclusive"; signal?: AbortSignal } }> = [];
  const argumentosDeLaTarea: number[] = [];
  const locks: LocksDelNavegador = {
    async request(nombre, opciones, alConceder) {
      pedidos.push({ nombre, opciones });
      // Como navigator.locks: el callback recibe el lock concedido.
      return alConceder({ name: nombre, mode: opciones.mode });
    },
  };
  const gestor = gestorDeLocks(locks);
  const tarea = (valor: number) => async (...argumentos: unknown[]): Promise<number> => {
    argumentosDeLaTarea.push(argumentos.length);
    return valor;
  };
  const controlador = new AbortController();
  assert.equal(await gestor.request("vicino-cuenta:u1", { mode: "exclusive" }, tarea(1)), 1);
  assert.equal(await gestor.request("vicino-cuenta:u1", { mode: "exclusive", signal: undefined }, tarea(2)), 2);
  assert.equal(await gestor.request("vicino-cuenta:u2", { mode: "exclusive", signal: controlador.signal }, tarea(3)), 3);

  assert.deepEqual(pedidos.map((p) => p.nombre), ["vicino-cuenta:u1", "vicino-cuenta:u1", "vicino-cuenta:u2"]);
  // Sin señal, ni la clave: lo que se pide es solo el modo.
  assert.deepEqual(Object.keys(pedidos[0]!.opciones), ["mode"]);
  assert.deepEqual(Object.keys(pedidos[1]!.opciones), ["mode"]);
  assert.deepEqual(pedidos.map((p) => p.opciones.mode), ["exclusive", "exclusive", "exclusive"]);
  // Con señal, la misma.
  assert.equal(pedidos[2]!.opciones.signal, controlador.signal);
  // La tarea corre dentro de la peticion, sin el lock, y su resultado (o su error) vuelve tal cual.
  assert.deepEqual(argumentosDeLaTarea, [0, 0, 0]);
  const fallo = new Error("la tarea fallo");
  await assert.rejects(gestor.request("vicino-cuenta:u1", { mode: "exclusive" }, async () => { throw fallo; }), (e: unknown) => e === fallo);
});

/** Un navigator.locks que rechaza al pedirlo, sin correr nada: documento inactivo, origen opaco. */
function locksQueRechaza(): { gestor: GestorDeCandados; pedidos: () => number } {
  let pedidos = 0;
  const gestor: GestorDeCandados = {
    request() {
      pedidos += 1;
      return Promise.reject(new DOMException("documento inactivo", "InvalidStateError"));
    },
  };
  return { gestor, pedidos: () => pedidos };
}

test("si navigator.locks rechaza antes de correr la tarea, la corre una sola vez en la cola de la pestaña y su resultado llega", async () => {
  const { gestor, pedidos } = locksQueRechaza();
  let avisos = 0;
  const candado = crearCandado({ locks: () => gestor, avisarSinLocks: () => { avisos += 1; } });
  let corridas = 0;
  // Sin tope, y con tope como lo piden el llavero, el cambio, Quitar y Salir de todas.
  assert.equal(await candado("u1", async () => { corridas += 1; return "sin tope"; }), "sin tope");
  assert.equal(await candado("u1", async () => { corridas += 1; return "con tope"; }, { esperaMaxMs: 1_000 }), "con tope");
  assert.equal(corridas, 2);
  assert.equal(pedidos(), 2);

  // Es la cola de la pestaña: dos tareas de la misma cuenta no se solapan.
  const registro: string[] = [];
  let soltar: () => void = () => {};
  const detenida = new Promise<void>((r) => { soltar = r; });
  const primera = candado("u1", async () => { registro.push("1:entra"); await detenida; registro.push("1:sale"); });
  const segunda = candado("u1", async () => { registro.push("2:entra"); });
  await pausa(10);
  assert.deepEqual(registro, ["1:entra"]);
  soltar();
  await Promise.all([primera, segunda]);
  assert.deepEqual(registro, ["1:entra", "1:sale", "2:entra"]);
  // El mismo aviso, una sola vez, que sin navigator.locks.
  assert.equal(avisos, 1);
});

test("si navigator.locks rechaza, la cola de la pestaña guarda el mismo tope: quien no la consigue a tiempo rechaza y su tarea nunca corre", async () => {
  const { gestor } = locksQueRechaza();
  const candado = crearCandado({ locks: () => gestor, avisarSinLocks: () => {} });
  let soltar: () => void = () => {};
  const detenida = new Promise<void>((r) => { soltar = r; });
  const ocupada = candado("u1", () => detenida);
  let corrio = false;
  const error = await aTiempo(candado("u1", async () => { corrio = true; }, { esperaMaxMs: 20 }).then(() => null, (e: unknown) => e));
  assert.ok(error instanceof EsperaDeCandadoAgotada, `rechazo esperado, llego: ${String(error)}`);
  soltar();
  await ocupada;
  await pausa(10);
  assert.equal(corrio, false);
});

test("el aviso lleva su causa: sin navigator.locks y navigator.locks que rechaza son avisos distintos, cada uno una sola vez", async () => {
  const causas: string[] = [];
  const { gestor } = locksQueRechaza();
  let hayLocks = false;
  const candado = crearCandado({
    locks: () => (hayLocks ? gestor : null),
    avisarSinLocks: (causa) => { causas.push(causa); },
  });
  // iOS 15.0-15.3: no hay navigator.locks.
  await candado("u1", async () => undefined);
  await candado("u2", async () => undefined, { esperaMaxMs: 1_000 });
  assert.deepEqual(causas, ["sin_locks"]);
  // Hay navigator.locks y rechaza: otra causa, tambien una sola vez (con y sin tope).
  hayLocks = true;
  await candado("u1", async () => undefined);
  await candado("u1", async () => undefined, { esperaMaxMs: 1_000 });
  await candado("u3", async () => undefined);
  assert.deepEqual(causas, ["sin_locks", "rechazo"]);
});

/**
 * Un reloj y unos temporizadores que el test maneja a mano: nada depende del
 * tiempo real. `avanzar` dispara los vencidos en orden y deja correr las
 * promesas entre uno y otro.
 */
function relojManual() {
  let ahora = 0;
  let ultimo = 0;
  const pendientes = new Map<number, { en: number; accion: () => void }>();
  const vaciar = async (): Promise<void> => {
    for (let i = 0; i < 5; i += 1) await setImmediate();
  };
  return {
    ahora: (): number => ahora,
    temporizadores: {
      setTimeout: (accion: () => void, ms: number): ReturnType<typeof setTimeout> => {
        ultimo += 1;
        pendientes.set(ultimo, { en: ahora + ms, accion });
        return ultimo as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeout: (id: ReturnType<typeof setTimeout> | undefined): void => {
        if (id !== undefined) pendientes.delete(id as unknown as number);
      },
    },
    async avanzar(ms: number): Promise<void> {
      const meta = ahora + ms;
      for (;;) {
        const siguiente = [...pendientes.entries()]
          .filter(([, p]) => p.en <= meta)
          .sort((a, b) => a[1].en - b[1].en)[0];
        if (!siguiente) break;
        pendientes.delete(siguiente[0]);
        ahora = Math.max(ahora, siguiente[1].en);
        siguiente[1].accion();
        await vaciar();
      }
      ahora = meta;
      await vaciar();
    },
    vaciar,
  };
}

test("si navigator.locks rechaza pasada parte del tope, el respaldo recibe lo que queda: quien espera se rinde al tope de siempre, no al casi doble", async () => {
  const reloj = relojManual();
  // navigator.locks no contesta hasta que el test lo rechaza.
  const rechazos: Array<() => void> = [];
  const rechazaCuandoSeLeDice: GestorDeCandados = {
    request<T>(): Promise<T> {
      return new Promise<T>((_, rechazar) => {
        rechazos.push(() => rechazar(new DOMException("documento inactivo", "InvalidStateError")));
      });
    },
  };
  const candado = crearCandado({
    locks: () => rechazaCuandoSeLeDice,
    avisarSinLocks: () => {},
    ahora: reloj.ahora,
    temporizadores: reloj.temporizadores,
  });

  // Una tarea que tambien cae al respaldo y se queda con la cola de la pestaña:
  // la segunda llamada tiene que esperar turno.
  let soltar: () => void = () => {};
  const detenida = new Promise<void>((r) => { soltar = r; });
  const bloqueo = candado("u1", () => detenida);
  await reloj.avanzar(5);

  // Pide en t=5 con un tope de 200: vence en t=205.
  let corrio = false;
  let resultado: unknown = "pendiente";
  const actual = (): unknown => resultado;
  void candado("u1", async () => { corrio = true; }, { esperaMaxMs: 200 }).then(
    () => { resultado = null; },
    (error: unknown) => { resultado = error; },
  );
  await reloj.avanzar(115); // t=120: navigator.locks rechaza ahora
  for (const rechazar of rechazos) rechazar();
  await reloj.vaciar();
  assert.equal(actual(), "pendiente", "t=120: sigue esperando en la cola de la pestaña");

  await reloj.avanzar(84); // t=204
  assert.equal(actual(), "pendiente", "t=204: todavia dentro del tope");
  await reloj.avanzar(1); // t=205: el tope original, no 120 + 200
  assert.ok(actual() instanceof EsperaDeCandadoAgotada, `rechazo esperado a t=205, llego: ${String(actual())}`);

  soltar();
  await bloqueo;
  await reloj.vaciar();
  assert.equal(corrio, false);
});
test("si la tarea ya empezó no se vuelve a correr: lo que rechace navigator.locks después, o la propia tarea, llega tal cual", async () => {
  const tardio = new DOMException("documento inactivo", "InvalidStateError");
  const deLaTarea = new Error("la tarea fallo");
  // Corre la tarea y despues rechaza por su cuenta.
  const rechazaDespues: GestorDeCandados = {
    async request(_nombre, _opciones, tarea) {
      await tarea();
      throw tardio;
    },
  };
  const concede: GestorDeCandados = { request: (_nombre, _opciones, tarea) => tarea() };
  let avisos = 0;
  const avisarSinLocks = (): void => { avisos += 1; };
  for (const opciones of [undefined, { esperaMaxMs: 1_000 }]) {
    let corridas = 0;
    const candado = crearCandado({ locks: () => rechazaDespues, avisarSinLocks });
    await assert.rejects(candado("u1", async () => { corridas += 1; }, opciones), (e: unknown) => e === tardio);
    assert.equal(corridas, 1);
    const otro = crearCandado({ locks: () => concede, avisarSinLocks });
    await assert.rejects(otro("u1", async () => { corridas += 1; throw deLaTarea; }, opciones), (e: unknown) => e === deLaTarea);
    assert.equal(corridas, 2);
  }
  // Nunca paso a la cola de la pestaña.
  assert.equal(avisos, 0);
});

test("agotada la espera con navigator.locks no cae a la cola de la pestaña: EsperaDeCandadoAgotada y la tarea no corre", async () => {
  const { gestor, senales } = locksRetenido();
  let avisos = 0;
  const candado = crearCandado({ locks: () => gestor, avisarSinLocks: () => { avisos += 1; } });
  let corrio = false;
  const error = await aTiempo(candado("u1", async () => { corrio = true; }, { esperaMaxMs: 20 }).then(() => null, (e: unknown) => e));
  assert.ok(error instanceof EsperaDeCandadoAgotada, `rechazo esperado, llego: ${String(error)}`);
  await pausa(20);
  assert.equal(corrio, false);
  assert.equal(avisos, 0);
  assert.equal(senales.length, 1);
});

/** Un navigator.locks que no hace caso a la señal: ni concede ni rechaza hasta que la prueba concede, tarde. */
function locksSordo(): { gestor: GestorDeCandados; concederTarde: () => Promise<void> } {
  const pendientes: Array<() => Promise<void>> = [];
  const gestor: GestorDeCandados = {
    request<T>(_nombre: string, _opciones: { mode: "exclusive"; signal?: AbortSignal }, tarea: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolver, rechazar) => {
        pendientes.push(() => tarea().then(resolver, rechazar));
      });
    },
  };
  const concederTarde = async (): Promise<void> => {
    for (const conceder of pendientes.splice(0)) await conceder();
  };
  return { gestor, concederTarde };
}

test("con un navigator.locks que no contesta nunca, ni a la señal, el tope vence igual; si concede tarde, la tarea no corre", async () => {
  const { gestor, concederTarde } = locksSordo();
  let avisos = 0;
  const candado = crearCandado({ locks: () => gestor, avisarSinLocks: () => { avisos += 1; } });
  let corrio = false;
  const error = await aTiempo(candado("u1", async () => { corrio = true; }, { esperaMaxMs: 20 }).then(() => null, (e: unknown) => e));
  assert.ok(error instanceof EsperaDeCandadoAgotada, `rechazo esperado, llego: ${String(error)}`);
  // Concedido despues del tope: quien llamo ya se rindio y su tarea no corre.
  await concederTarde();
  assert.equal(corrio, false);
  assert.equal(avisos, 0);
});
