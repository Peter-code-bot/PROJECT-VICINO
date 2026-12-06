import assert from "node:assert/strict";
import test, { mock } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { crearClienteDeCuenta, crearRegistroDeClientes } from "./cliente-de-cuenta";
import { SesionDeCuentaNoDisponible } from "./llavero";

const URL_SINTETICA = "https://sintetico.supabase.invalid";
const ANON = "anon-sintetica";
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

test("apagado: cliente() lanza y la fabrica no se llama", () => {
  const creados: string[] = [];
  const registro = crearRegistroDeClientes(fabricaFalsa(creados, new Map()), () => false);
  assert.throws(() => registro.cliente(B));
  assert.deepEqual(creados, []);
});

test("memoriza por cuenta", () => {
  const creados: string[] = [];
  const registro = crearRegistroDeClientes(fabricaFalsa(creados, new Map()), () => true);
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
  const registro = crearRegistroDeClientes(fabricaFalsa(creados, falsos), () => true);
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
  const registro = crearRegistroDeClientes(fabricaFalsa(creados, falsos), () => true);
  const b = registro.cliente(B);
  registro.cliente(C);
  registro.soltarExcepto(new Set([B]));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(falsos.get(C)?.eventos, ["removeAllChannels", "disconnect"]);
  assert.deepEqual(falsos.get(B)?.eventos, []);
  assert.equal(registro.cliente(B), b);
});
