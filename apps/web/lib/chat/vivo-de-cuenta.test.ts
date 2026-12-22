/**
 * abrirVivoDeCuenta y cuentasParaVivo: los no leidos en vivo de una cuenta
 * dormida, con un cliente, un Realtime y un controlador falsos, y el reloj de
 * node:test. Nada sale a la red.
 * Spec: openspec/changes/chat-multicuentas/design.md, D13 y D14.
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Cuenta } from "@/lib/cuentas/boveda";
import type { Database } from "@/types/database.types";
import type { ResultadoNoLeidos } from "./nucleos/no-leidos";
import { abrirVivoDeCuenta, cuentasParaVivo, type OpcionesVivo, type VivoDeCuenta } from "./vivo-de-cuenta";

const A = "aaaaaaaa-0000-4000-8000-00000000000a"; // la cuenta activa
const B = "bbbbbbbb-0000-4000-8000-00000000000b"; // la cuenta dormida
const C = "cccccccc-0000-4000-8000-00000000000c";
const COMPRADOR = `chat-unread-buyer:${B}`;
const VENDEDOR = `chat-unread-seller:${B}`;

const bien = (count: number): ResultadoNoLeidos => ({ count, userId: B, error: null });
const CON_ERROR: ResultadoNoLeidos = { count: 0, userId: B, error: "No se pudo actualizar el contador" };

/** Lo que contesta `contar`: un resultado, una excepcion o una promesa que el test resuelve. */
type Respuesta = ResultadoNoLeidos | Error | Promise<ResultadoNoLeidos>;

interface CanalFalso {
  topic: string;
  tipo: string | null;
  config: unknown;
  /** El callback de postgres_changes: lo que dispara un cambio de la base. */
  cambio: () => void;
  /** El callback de subscribe: SUBSCRIBED, CHANNEL_ERROR... */
  estado: (status: string) => void;
}

interface Banco {
  vivo: VivoDeCuenta;
  /** Todo en orden: contar, alConteo:<n>, alCambio, alFallar, setAuth(<argumentos>), registrar:<topic>, quitar:<topic>. */
  registro: string[];
  canales: CanalFalso[];
  fallos: unknown[];
  respuesta: Respuesta;
  /** Lo que deja setAuth() en accessTokenValue. */
  token: string | null;
  /** Lo que hace setAuth(): nada, lanzar un error o esperar una promesa que el test rechaza. */
  setAuth: Error | Promise<void> | null;
}

function relojFalso(t: TestContext): void {
  t.mock.timers.enable({ apis: ["setTimeout"] });
}

/** Deja correr las promesas pendientes; el reloj falso no avanza. */
async function vaciar(): Promise<void> {
  await setImmediate();
  await setImmediate();
}

function cuantos(banco: Banco, entrada: string): number {
  return banco.registro.filter((e) => e === entrada).length;
}

function montar(
  inicial: { respuesta?: Respuesta; token?: string | null; setAuth?: Error | Promise<void> | null } = {},
): Banco {
  const banco: Banco = {
    vivo: { cerrar() {}, alVolver() {} },
    registro: [],
    canales: [],
    fallos: [],
    respuesta: inicial.respuesta ?? bien(2),
    token: inicial.token === undefined ? "jwt-de-b" : inicial.token,
    setAuth: inicial.setAuth ?? null,
  };
  const realtime = {
    accessTokenValue: null as string | null,
    async setAuth(...argumentos: unknown[]): Promise<void> {
      banco.registro.push(`setAuth(${argumentos.length})`);
      const fallo = banco.setAuth;
      if (fallo instanceof Error) throw fallo;
      if (fallo) await fallo;
      realtime.accessTokenValue = banco.token;
    },
  };
  const supabase = {
    realtime,
    channel(topic: string) {
      const canal: CanalFalso = { topic, tipo: null, config: null, cambio: () => {}, estado: () => {} };
      banco.canales.push(canal);
      const constructor = {
        on(tipo: string, config: unknown, alCambio: () => void) {
          canal.tipo = tipo;
          canal.config = config;
          canal.cambio = alCambio;
          return constructor;
        },
        subscribe(alEstado: (status: string) => void) {
          canal.estado = alEstado;
          return constructor;
        },
      };
      return constructor;
    },
  } as unknown as SupabaseClient<Database>;
  // Crea el canal en el acto; el real lo crea en su siguiente vuelta.
  const controlador: OpcionesVivo["controlador"] = {
    registrar(topic, crear) {
      banco.registro.push(`registrar:${topic}`);
      let quitado = false;
      crear({ vigente: () => !quitado });
      return () => {
        if (quitado) return;
        quitado = true;
        banco.registro.push(`quitar:${topic}`);
      };
    },
  };
  banco.vivo = abrirVivoDeCuenta({
    userId: B,
    supabase,
    controlador,
    async contar() {
      banco.registro.push("contar");
      const respuesta = banco.respuesta;
      if (respuesta instanceof Error) throw respuesta;
      return respuesta;
    },
    alConteo: (count) => banco.registro.push(`alConteo:${count}`),
    alCambio: () => banco.registro.push("alCambio"),
    alFallar: (error) => {
      banco.registro.push("alFallar");
      banco.fallos.push(error);
    },
  });
  return banco;
}

/** Abre y deja registrados los dos canales; devuelve desde donde mirar el registro. */
async function abierto(): Promise<{ banco: Banco; desde: number }> {
  const banco = montar();
  await vaciar();
  return { banco, desde: banco.registro.length };
}

test("no registra canales hasta que el primer conteo responde", async (t) => {
  relojFalso(t);

  const lanza = new Error("red caida");
  const conExcepcion = montar({ respuesta: lanza });
  const conError = montar({ respuesta: CON_ERROR });
  let responder: (resultado: ResultadoNoLeidos) => void = () => {};
  const enVuelo = montar({ respuesta: new Promise((resolver) => { responder = resolver; }) });
  await vaciar();

  // Si lanza o devuelve error: ni setAuth ni canales, solo el aviso.
  assert.deepEqual(conExcepcion.registro, ["contar", "alFallar"]);
  assert.equal(conExcepcion.fallos[0], lanza);
  assert.deepEqual(conError.registro, ["contar", "alFallar"]);
  assert.ok(conError.fallos[0] instanceof Error);
  assert.equal((conError.fallos[0] as Error).message, "No se pudo actualizar el contador");

  // Mientras no responde, tampoco.
  assert.deepEqual(enVuelo.registro, ["contar"]);
  responder(bien(3));
  await vaciar();
  assert.deepEqual(enVuelo.registro, ["contar", "alConteo:3", "setAuth(0)", `registrar:${COMPRADOR}`, `registrar:${VENDEDOR}`]);

  for (const banco of [conExcepcion, conError, enVuelo]) banco.vivo.cerrar();
});

test("tras el primer conteo registra los dos canales de esa cuenta", async (t) => {
  relojFalso(t);
  const banco = montar();
  // Cuenta en el acto; lo demas espera la respuesta.
  assert.deepEqual(banco.registro, ["contar"]);
  await vaciar();

  // setAuth() SIN argumentos va antes de registrar: Realtime pide el token
  // de la cuenta a su callback, y lo vuelve a pedir en cada latido.
  assert.deepEqual(banco.registro, ["contar", "alConteo:2", "setAuth(0)", `registrar:${COMPRADOR}`, `registrar:${VENDEDOR}`]);
  // Espejo de use-chat-unread-count.ts:53-76; cambiar ambos. Con el id de la dormida.
  assert.deepEqual(
    banco.canales.map((canal) => [canal.topic, canal.tipo, canal.config]),
    [
      [COMPRADOR, "postgres_changes", { event: "*", schema: "public", table: "chats", filter: `comprador_id=eq.${B}` }],
      [VENDEDOR, "postgres_changes", { event: "*", schema: "public", table: "chats", filter: `vendedor_id=eq.${B}` }],
    ],
  );

  // Una relectura posterior no vuelve a registrar ni a pedir setAuth.
  const desde = banco.registro.length;
  banco.canales[0]!.cambio();
  t.mock.timers.tick(300);
  await vaciar();
  assert.deepEqual(banco.registro.slice(desde), ["alCambio", "contar", "alConteo:2"]);
  banco.vivo.cerrar();
});

test("sin token de Realtime tras setAuth() no registra ningun canal y reintenta", async (t) => {
  relojFalso(t);
  const sinToken = montar({ token: null });
  const vacio = montar({ token: "" });
  await vaciar();

  for (const banco of [sinToken, vacio]) {
    assert.deepEqual(banco.registro, ["contar", "alConteo:2", "setAuth(0)", "alFallar"]);
    assert.ok(banco.fallos[0] instanceof Error);
    assert.equal(banco.canales.length, 0);
  }

  // Con token a la vuelta siguiente (30 s) registra.
  sinToken.token = "jwt-de-b";
  const desde = sinToken.registro.length;
  t.mock.timers.tick(29_999);
  await vaciar();
  assert.deepEqual(sinToken.registro.slice(desde), []);
  t.mock.timers.tick(1);
  await vaciar();
  assert.deepEqual(sinToken.registro.slice(desde), ["contar", "alConteo:2", "setAuth(0)", `registrar:${COMPRADOR}`, `registrar:${VENDEDOR}`]);

  for (const banco of [sinToken, vacio]) banco.vivo.cerrar();
});

test("un cambio relee una sola vez a los 300 ms y avisa a la bandeja", async (t) => {
  relojFalso(t);
  const { banco, desde } = await abierto();
  banco.respuesta = bien(5);
  const [comprador, vendedor] = banco.canales;

  comprador!.cambio();
  vendedor!.cambio();
  comprador!.cambio();
  t.mock.timers.tick(299);
  await vaciar();
  assert.deepEqual(banco.registro.slice(desde), []);

  t.mock.timers.tick(1);
  await vaciar();
  assert.deepEqual(banco.registro.slice(desde), ["alCambio", "contar", "alConteo:5"]);

  t.mock.timers.tick(600_000);
  await vaciar();
  assert.deepEqual(banco.registro.slice(desde), ["alCambio", "contar", "alConteo:5"]);
  banco.vivo.cerrar();
});

test("al suscribirse relee el conteo sin avisar a la bandeja", async (t) => {
  relojFalso(t);
  const { banco, desde } = await abierto();
  const [comprador, vendedor] = banco.canales;

  // SUBSCRIBED no es un cambio: relee los no leidos, no la lista.
  comprador!.estado("SUBSCRIBED");
  vendedor!.estado("SUBSCRIBED");
  t.mock.timers.tick(300);
  await vaciar();
  assert.deepEqual(banco.registro.slice(desde), ["contar", "alConteo:2"]);

  // Un error del canal no relee ni avisa: lo recupera el canal.
  comprador!.estado("CHANNEL_ERROR");
  t.mock.timers.tick(600_000);
  await vaciar();
  assert.deepEqual(banco.registro.slice(desde), ["contar", "alConteo:2"]);

  // Un cambio seguido de SUBSCRIBED en el mismo rebote sigue avisando.
  const despues = banco.registro.length;
  comprador!.cambio();
  vendedor!.estado("SUBSCRIBED");
  t.mock.timers.tick(300);
  await vaciar();
  assert.deepEqual(banco.registro.slice(despues), ["alCambio", "contar", "alConteo:2"]);
  banco.vivo.cerrar();
});

test("si el conteo falla reintenta a los 30 s, 1, 2 y 5 min", async (t) => {
  relojFalso(t);
  const banco = montar({ respuesta: new Error("sin red") });
  await vaciar();
  assert.equal(cuantos(banco, "contar"), 1);

  // Despues de los cuatro, sigue cada 5 min.
  for (const espera of [30_000, 60_000, 120_000, 300_000, 300_000]) {
    const antes = cuantos(banco, "contar");
    t.mock.timers.tick(espera - 1);
    await vaciar();
    assert.equal(cuantos(banco, "contar"), antes, `nada antes de ${espera} ms`);
    t.mock.timers.tick(1);
    await vaciar();
    assert.equal(cuantos(banco, "contar"), antes + 1, `reintenta a los ${espera} ms`);
  }
  assert.equal(cuantos(banco, "alFallar"), 6);
  assert.equal(banco.canales.length, 0);

  // Al responder, registra; y la espera vuelve a empezar en 30 s.
  banco.respuesta = bien(1);
  t.mock.timers.tick(300_000);
  await vaciar();
  assert.equal(cuantos(banco, `registrar:${COMPRADOR}`), 1);
  assert.equal(cuantos(banco, `registrar:${VENDEDOR}`), 1);

  banco.respuesta = new Error("sin red otra vez");
  banco.vivo.alVolver();
  await vaciar();
  const antes = cuantos(banco, "contar");
  t.mock.timers.tick(29_999);
  await vaciar();
  assert.equal(cuantos(banco, "contar"), antes);
  t.mock.timers.tick(1);
  await vaciar();
  assert.equal(cuantos(banco, "contar"), antes + 1);
  banco.vivo.cerrar();
});

test("cerrar quita los canales y no relee más", async (t) => {
  relojFalso(t);
  const { banco, desde } = await abierto();
  const [comprador, vendedor] = banco.canales;

  // Un cambio en el rebote cuando se cierra: no llega a releer.
  comprador!.cambio();
  banco.vivo.cerrar();
  assert.deepEqual(banco.registro.slice(desde), [`quitar:${COMPRADOR}`, `quitar:${VENDEDOR}`]);

  comprador!.cambio();
  vendedor!.estado("SUBSCRIBED");
  banco.vivo.alVolver();
  banco.vivo.cerrar();
  t.mock.timers.tick(600_000);
  await vaciar();
  assert.deepEqual(banco.registro.slice(desde), [`quitar:${COMPRADOR}`, `quitar:${VENDEDOR}`]);

  // Con un reintento pendiente: no vuelve a contar.
  const fallando = montar({ respuesta: new Error("sin red") });
  await vaciar();
  fallando.vivo.cerrar();
  t.mock.timers.tick(600_000);
  await vaciar();
  assert.deepEqual(fallando.registro, ["contar", "alFallar"]);

  // Con el conteo en vuelo: su respuesta ya no cuenta ni registra.
  let responder: (resultado: ResultadoNoLeidos) => void = () => {};
  const enVuelo = montar({ respuesta: new Promise((resolver) => { responder = resolver; }) });
  enVuelo.vivo.cerrar();
  responder(bien(4));
  await vaciar();
  assert.deepEqual(enVuelo.registro, ["contar"]);
});

test("alVolver relee el conteo y avisa a la bandeja", async (t) => {
  relojFalso(t);
  const { banco, desde } = await abierto();
  banco.respuesta = bien(7);

  // Quita los canales en el acto: se recrean despues de setAuth(), con el
  // token de ahora y no con el que tenian al irse a segundo plano.
  banco.vivo.alVolver();
  assert.deepEqual(banco.registro.slice(desde), [`quitar:${COMPRADOR}`, `quitar:${VENDEDOR}`, "alCambio", "contar"]);

  await vaciar();
  assert.deepEqual(banco.registro.slice(desde), [
    `quitar:${COMPRADOR}`, `quitar:${VENDEDOR}`, "alCambio", "contar",
    "alConteo:7", "setAuth(0)", `registrar:${COMPRADOR}`, `registrar:${VENDEDOR}`,
  ]);
  banco.vivo.cerrar();
});

test("alVolver descarta el conteo que estaba en vuelo", async (t) => {
  relojFalso(t);
  let responder: (resultado: ResultadoNoLeidos) => void = () => {};
  const banco = montar({ respuesta: new Promise((resolver) => { responder = resolver; }) });

  banco.respuesta = bien(6);
  banco.vivo.alVolver();
  responder(bien(1));
  await vaciar();

  // El 1 es de antes de volver: solo cuenta el 6, y se registra una vez.
  assert.deepEqual(banco.registro, [
    "contar", "alCambio", "contar",
    "alConteo:6", "setAuth(0)", `registrar:${COMPRADOR}`, `registrar:${VENDEDOR}`,
  ]);
  banco.vivo.cerrar();
});

test("los callbacks de los canales viejos no hacen nada tras alVolver", async (t) => {
  relojFalso(t);
  const { banco, desde } = await abierto();
  const [compradorViejo, vendedorViejo] = banco.canales;

  banco.vivo.alVolver();
  await vaciar();
  const trasVolver = banco.registro.length;
  assert.ok(banco.registro.slice(desde).includes(`registrar:${COMPRADOR}`), "los canales nuevos ya estan");

  // Los canales viejos ya se quitaron: su cambio y su SUBSCRIBED no releen ni avisan.
  compradorViejo!.cambio();
  vendedorViejo!.cambio();
  compradorViejo!.estado("SUBSCRIBED");
  vendedorViejo!.estado("SUBSCRIBED");
  t.mock.timers.tick(600_000);
  await vaciar();
  assert.deepEqual(banco.registro.slice(trasVolver), []);

  // Los nuevos si responden.
  banco.canales[2]!.cambio();
  t.mock.timers.tick(300);
  await vaciar();
  assert.deepEqual(banco.registro.slice(trasVolver), ["alCambio", "contar", "alConteo:2"]);
  banco.vivo.cerrar();
});

test("alVolver con un token vacio no registra canales y reintenta a los 30 s", async (t) => {
  relojFalso(t);
  const { banco, desde } = await abierto();
  banco.token = "";

  banco.vivo.alVolver();
  await vaciar();
  assert.deepEqual(banco.registro.slice(desde), [
    `quitar:${COMPRADOR}`, `quitar:${VENDEDOR}`, "alCambio", "contar", "alConteo:2", "setAuth(0)", "alFallar",
  ]);
  assert.ok(banco.fallos[0] instanceof Error);
  assert.equal(banco.canales.length, 2, "no se creo ningun canal sin token");

  banco.token = "jwt-de-b";
  const antes = banco.registro.length;
  t.mock.timers.tick(30_000);
  await vaciar();
  assert.deepEqual(banco.registro.slice(antes), [
    "contar", "alConteo:2", "setAuth(0)", `registrar:${COMPRADOR}`, `registrar:${VENDEDOR}`,
  ]);
  banco.vivo.cerrar();
});

test("un setAuth() que rechaza avisa, no registra canales y reintenta a los 30 s", async (t) => {
  relojFalso(t);
  const lanza = new Error("setAuth roto");
  const banco = montar({ setAuth: lanza });
  await vaciar();

  assert.deepEqual(banco.registro, ["contar", "alConteo:2", "setAuth(0)", "alFallar"]);
  assert.equal(banco.fallos[0], lanza);
  assert.equal(banco.canales.length, 0);

  banco.setAuth = null;
  t.mock.timers.tick(30_000);
  await vaciar();
  assert.equal(cuantos(banco, `registrar:${COMPRADOR}`), 1);
  assert.equal(cuantos(banco, `registrar:${VENDEDOR}`), 1);
  assert.equal(cuantos(banco, "alFallar"), 1);
  banco.vivo.cerrar();
});

test("un setAuth() que rechaza despues de cerrar o de alVolver no avisa", async (t) => {
  relojFalso(t);

  // Cerrado mientras setAuth() esta en vuelo.
  let rechazarCierre: (error: Error) => void = () => {};
  const cerrada = montar({ setAuth: new Promise<void>((_, rechazar) => { rechazarCierre = rechazar; }) });
  await vaciar();
  assert.deepEqual(cerrada.registro, ["contar", "alConteo:2", "setAuth(0)"]);
  cerrada.vivo.cerrar();
  rechazarCierre(new Error("tarde"));
  t.mock.timers.tick(600_000);
  await vaciar();
  assert.deepEqual(cerrada.registro, ["contar", "alConteo:2", "setAuth(0)"]);

  // alVolver mientras setAuth() esta en vuelo: su rechazo es de una vuelta vieja.
  let rechazarVuelta: (error: Error) => void = () => {};
  const vuelta = montar({ setAuth: new Promise<void>((_, rechazar) => { rechazarVuelta = rechazar; }) });
  await vaciar();
  vuelta.vivo.alVolver();
  vuelta.setAuth = null;
  rechazarVuelta(new Error("de la vuelta vieja"));
  await vaciar();
  assert.equal(cuantos(vuelta, "alFallar"), 0);
  assert.equal(cuantos(vuelta, `registrar:${COMPRADOR}`), 1);
  vuelta.vivo.cerrar();
});

test("cuentasParaVivo: apagado, sin activa o sin dormidas da []", () => {
  const cuenta = (userId: string, ultimoUso: number): Cuenta => ({
    userId,
    email: `${userId.slice(0, 1)}@example.test`,
    nombre: `Cuenta ${userId.slice(0, 1)}`,
    username: null,
    foto: null,
    accessToken: "token-de-prueba",
    refreshToken: "refresh-de-prueba",
    ultimoUso,
  });
  const cuentas = [cuenta(A, 3), cuenta(B, 2), cuenta(C, 1)];

  assert.deepEqual(cuentasParaVivo(cuentas, A, false), []);
  assert.deepEqual(cuentasParaVivo(cuentas, "", true), []);
  assert.deepEqual(cuentasParaVivo([cuenta(A, 3)], A, true), []);
  assert.deepEqual(cuentasParaVivo([], A, true), []);

  // Encendido: las dormidas, en el orden de la boveda.
  assert.deepEqual(cuentasParaVivo(cuentas, A, true).map((c) => c.userId), [B, C]);
});
