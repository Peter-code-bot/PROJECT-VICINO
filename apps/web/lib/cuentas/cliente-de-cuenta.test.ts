import assert from "node:assert/strict";
import test, { afterEach, mock } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import {
  CLAVE_BOVEDA,
  actualizarTokens,
  guardarCuenta,
  instantaneaBovedaServidor,
  interpretarBoveda,
  leerCuentas,
  quitarCuenta,
  suscribirBoveda,
  vaciarBoveda,
  type DatosCuenta,
} from "./boveda";
import { crearClienteDeCuenta, crearRegistroDeClientes, type BovedaDelRegistro, type RegistroDeClientes } from "./cliente-de-cuenta";
import { SesionDeCuentaNoDisponible } from "./llavero";
import { instalarWindowFalso, type WindowFalso } from "./pruebas-entorno";

const URL_SINTETICA = "https://sintetico.supabase.invalid";
const ANON = "anon-sintetica";
const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";

interface Llamada {
  url: string;
  headers: Headers;
}

function fetchQueRegistra(llamadas: Llamada[]): typeof fetch {
  return async (entrada, init) => {
    llamadas.push({ url: String(entrada), headers: new Headers(init?.headers) });
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  };
}

test("si el llavero lanza, la peticion falla y no sale ninguna", async () => {
  const llamadas: Llamada[] = [];
  // El constructor de supabase-js pide el token una vez para Realtime y lo
  // reporta con console.warn si falla: aqui se silencia para no ensuciar la salida.
  const aviso = mock.method(console, "warn", () => undefined);
  try {
    const cliente = crearClienteDeCuenta(B, {
      url: URL_SINTETICA,
      anonKey: ANON,
      token: async () => {
        throw new SesionDeCuentaNoDisponible("vencida");
      },
      fetch: fetchQueRegistra(llamadas),
    });
    let fallo = false;
    try {
      const { error } = await cliente.from("profiles").select("id").limit(1);
      fallo = error !== null;
    } catch {
      fallo = true;
    }
    assert.equal(fallo, true);
    assert.equal(llamadas.length, 0);
  } finally {
    aviso.mock.restore();
  }
});

test("con token, la peticion lleva Authorization: Bearer tok-B y apikey anon", async () => {
  const llamadas: Llamada[] = [];
  const cliente = crearClienteDeCuenta(B, {
    url: URL_SINTETICA,
    anonKey: ANON,
    token: async (userId) => (userId === B ? "tok-B" : "otro"),
    fetch: fetchQueRegistra(llamadas),
  });
  await cliente.from("profiles").select("id").limit(1);
  const [llamada] = llamadas;
  assert.equal(llamadas.length, 1);
  assert.equal(llamada?.headers.get("authorization"), "Bearer tok-B");
  assert.equal(llamada?.headers.get("apikey"), ANON);
  assert.equal(llamada?.url.includes("tok-B"), false);
  await cliente.removeAllChannels();
  cliente.realtime.disconnect();
});

interface ClienteFalso {
  userId: string;
  eventos: string[];
}

function fabricaFalsa(creados: string[], falsos: Map<string, ClienteFalso>): (userId: string) => SupabaseClient<Database> {
  return (userId) => {
    creados.push(userId);
    const falso: ClienteFalso = { userId, eventos: [] };
    falsos.set(userId, falso);
    return {
      removeAllChannels: async () => {
        falso.eventos.push("removeAllChannels");
        return [];
      },
      realtime: {
        disconnect: () => {
          falso.eventos.push("disconnect");
        },
      },
    } as unknown as SupabaseClient<Database>;
  };
}

/** Una boveda que nunca avisa y siempre tiene a B y a C, para lo que no depende de ella. */
function bovedaQuieta(suscripciones: string[] = []): BovedaDelRegistro {
  return {
    suscribir: () => {
      suscripciones.push("suscribir");
      return () => {};
    },
    cuentas: () => new Set([B, C]),
  };
}

test("apagado: cliente() lanza, la fabrica no se llama y la boveda no se oye", () => {
  const creados: string[] = [];
  const suscripciones: string[] = [];
  const registro = crearRegistroDeClientes(fabricaFalsa(creados, new Map()), () => false, bovedaQuieta(suscripciones));
  assert.throws(() => registro.cliente(B));
  assert.deepEqual(creados, []);
  assert.deepEqual(suscripciones, []);
});

test("memoriza por cuenta", () => {
  const creados: string[] = [];
  const registro = crearRegistroDeClientes(fabricaFalsa(creados, new Map()), () => true, bovedaQuieta());
  const b1 = registro.cliente(B);
  const b2 = registro.cliente(B);
  const c1 = registro.cliente(C);
  assert.equal(b1, b2);
  assert.notEqual(b1, c1);
  assert.deepEqual(creados, [B, C]);
});

test("soltar quita los canales, desconecta Realtime y olvida", async () => {
  const creados: string[] = [];
  const falsos = new Map<string, ClienteFalso>();
  const registro = crearRegistroDeClientes(fabricaFalsa(creados, falsos), () => true, bovedaQuieta());
  registro.cliente(B);
  registro.soltar(B);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(falsos.get(B)?.eventos, ["removeAllChannels", "disconnect"]);
  registro.cliente(B);
  assert.deepEqual(creados, [B, B]);
  // Soltar una cuenta que no tiene cliente no hace nada ni lanza.
  registro.soltar(C);
});

test("soltarExcepto suelta solo las que ya no estan", async () => {
  const creados: string[] = [];
  const falsos = new Map<string, ClienteFalso>();
  const registro = crearRegistroDeClientes(fabricaFalsa(creados, falsos), () => true, bovedaQuieta());
  const b = registro.cliente(B);
  registro.cliente(C);
  registro.soltarExcepto(new Set([B]));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(falsos.get(C)?.eventos, ["removeAllChannels", "disconnect"]);
  assert.deepEqual(falsos.get(B)?.eventos, []);
  assert.equal(registro.cliente(B), b);
});

// --- Con la boveda de verdad (boveda.ts) sobre un window falso ---

function datos(userId: string): DatosCuenta {
  const letra = userId.slice(-1);
  return {
    userId,
    email: `${letra}@correo.invalid`,
    nombre: `Cuenta ${letra}`,
    username: null,
    foto: null,
    accessToken: `access-${letra}`,
    refreshToken: `refresh-${letra}`,
  };
}

/** Los avisos de la boveda se oyen en la tarea siguiente: esto espera a que pase. */
const siguienteTarea = (): Promise<void> => new Promise((listo) => setTimeout(listo, 0));

/** Las suscripciones vivas del registro, para soltarlas al acabar cada prueba. */
const oyendo = new Set<() => void>();
afterEach(async () => {
  // Que ningun barrido pendiente caiga en la prueba siguiente.
  await siguienteTarea();
  for (const dejar of [...oyendo]) dejar();
  delete (globalThis as { window?: unknown }).window;
});

/** El registro con los mismos cables que puertos.ts y A, B y C guardadas. */
function conBoveda(): {
  ventana: WindowFalso;
  registro: RegistroDeClientes;
  creados: string[];
  eventos: (userId: string) => string[];
} {
  const ventana = instalarWindowFalso();
  for (const userId of [A, B, C]) guardarCuenta(datos(userId));
  const creados: string[] = [];
  const falsos = new Map<string, ClienteFalso>();
  const boveda: BovedaDelRegistro = {
    suscribir(alCambiar) {
      const dejar = suscribirBoveda(alCambiar);
      const dejarDeOir = (): void => {
        oyendo.delete(dejarDeOir);
        dejar();
      };
      oyendo.add(dejarDeOir);
      return dejarDeOir;
    },
    cuentas: () => new Set(leerCuentas().map((cuenta) => cuenta.userId)),
  };
  const registro = crearRegistroDeClientes(fabricaFalsa(creados, falsos), () => true, boveda);
  return { ventana, registro, creados, eventos: (userId) => falsos.get(userId)?.eventos ?? [] };
}

test("una cuenta que sale de la bóveda suelta su cliente, en la tarea siguiente y no dentro del aviso", async () => {
  const { registro, creados, eventos } = conBoveda();
  const b = registro.cliente(B);
  registro.cliente(C);

  quitarCuenta(C);
  // Dentro del aviso no: el chat de C se desmonta, y quita sus canales, en el
  // render que dispara ese mismo aviso, y su cliente se suelta despues.
  assert.deepEqual(eventos(C), []);
  await siguienteTarea();
  assert.deepEqual(eventos(C), ["removeAllChannels", "disconnect"]);
  assert.deepEqual(eventos(B), []);
  assert.equal(registro.cliente(B), b);

  // Olvidado: si C vuelve y se pide, es un cliente nuevo.
  guardarCuenta(datos(C));
  registro.cliente(C);
  assert.deepEqual(creados, [B, C, C]);
});

test("también si la quita otra pestaña o se vacía la bóveda; sin clientes, deja de oírla", async () => {
  const { ventana, registro, eventos } = conBoveda();
  registro.cliente(B);
  registro.cliente(C);

  // Otra pestaña quita a B: aqui solo llega el evento `storage`.
  const sinB = interpretarBoveda(ventana.localStorage.datos.get(CLAVE_BOVEDA) ?? "[]").filter((cuenta) => cuenta.userId !== B);
  ventana.localStorage.datos.set(CLAVE_BOVEDA, JSON.stringify(sinB));
  ventana.disparar("storage");
  await siguienteTarea();
  assert.deepEqual(eventos(B), ["removeAllChannels", "disconnect"]);
  assert.deepEqual(eventos(C), []);

  // Salir de todas vacia la boveda.
  vaciarBoveda();
  await siguienteTarea();
  assert.deepEqual(eventos(C), ["removeAllChannels", "disconnect"]);
  assert.equal(ventana.oyentes.get("storage")?.size ?? 0, 0);
});

test("la pasada de hidratación no suelta nada: cuenta la bóveda de verdad, no la instantánea del servidor", async () => {
  const { registro, eventos } = conBoveda();
  // El chat de B, abierto en frio desde un enlace, ya tiene su cliente.
  const b = registro.cliente(B);

  // En esa pasada useCuentas pinta la instantanea del servidor, sin cuentas...
  assert.deepEqual(interpretarBoveda(instantaneaBovedaServidor()), []);
  // ...y la boveda avisa: RegistroCuentaActiva guarda la cuenta activa.
  guardarCuenta(datos(A));
  await siguienteTarea();

  assert.deepEqual(eventos(B), []);
  assert.equal(registro.cliente(B), b);
});

test("el cliente que el chat aún usa no se suelta mientras su cuenta siga en la bóveda", async () => {
  const { ventana, registro, eventos } = conBoveda();
  const b = registro.cliente(B);
  registro.cliente(C);

  // Pasa de todo menos que B salga: sale otra cuenta, el llavero rota los
  // tokens de B y otra pestaña escribe.
  quitarCuenta(C);
  assert.equal(actualizarTokens(B, { accessToken: "access-b2", refreshToken: "refresh-b2" }), true);
  ventana.disparar("storage");
  await siguienteTarea();

  assert.deepEqual(eventos(B), []);
  assert.equal(registro.cliente(B), b);
  assert.deepEqual(eventos(C), ["removeAllChannels", "disconnect"]);
});
