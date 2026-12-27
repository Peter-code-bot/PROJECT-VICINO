/**
 * Los canales en vivo con supabase-js de verdad y un servidor que hace lo mismo que el suyo: deja entrar a cualquiera, y
 * lo que pasa solo se lo cuenta a quien trae el pase de una sesión.
 */
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { createClient, type SupabaseClientOptions } from "@supabase/supabase-js";
import { cargarReal } from "../pruebas/cargar-real";

type Gestor = typeof import("./canales-gestionados");
type Navegador = typeof import("../supabase/client");
type Lectura = { data: { session: { access_token: string } | null }; error: Error | null };
type Mensaje = { topic: string; event: string; ref: string; payload: { access_token?: string; config?: { postgres_changes: object[] } } };

const LLAVE = "llave-publica";
const PASE = "pase";
const RENOVADO = "pase-renovado";
const con = (pase: string) => async (): Promise<Lectura> => ({ data: { session: { access_token: pase } }, error: null });
const SIN_SESION = async (): Promise<Lectura> => ({ data: { session: null }, error: null });
const NO_SE_RENUEVA = async (): Promise<Lectura> => ({ data: { session: null }, error: new Error("Failed to fetch") });
const NO_CONTESTA = () => new Promise<Lectura>(() => {});

afterEach(() => mock.timers.reset());

/** El cliente de la app y su gestor de canales. `leer` es lo que contesta la sesión guardada. */
async function conectar(leer: () => Promise<Lectura>) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase-falso.invalid";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = LLAVE;
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const mundo = { leer, lecturas: 0, vigente: PASE };
  /** Cada canal que entró, y con qué pase. */
  const entradas: Array<[canal: string, pase?: string]> = [];
  const pases = new Map<string, string | undefined>();
  const enchufes: Enchufe[] = [];

  class Enchufe {
    readyState = 0;
    onopen?: () => void;
    onmessage?: (mensaje: { data: string }) => void;
    onclose?: (cierre: { code: number }) => void;
    constructor() {
      enchufes.push(this);
      queueMicrotask(() => { this.readyState = 1; this.onopen?.(); });
    }
    send(crudo: string) {
      const { topic, event, ref, payload } = JSON.parse(crudo) as Mensaje;
      if (event === "phx_join") entradas.push([topic.replace("realtime:", ""), payload.access_token]);
      if (event === "phx_join" || event === "access_token") pases.set(topic, payload.access_token);
      const postgres_changes = payload.config?.postgres_changes.map((pedido, n) => ({ ...pedido, id: n + 1 }));
      queueMicrotask(() => this.recibe({ topic, event: "phx_reply", ref, payload: { status: "ok", response: { postgres_changes } } }));
    }
    recibe(mensaje: object) { this.onmessage?.({ data: JSON.stringify(mensaje) }); }
    close() { this.readyState = 3; queueMicrotask(() => this.onclose?.({ code: 1_000 })); }
  }

  const { createClient: clienteDeLaApp } = await cargarReal<Navegador>("lib/supabase/client.ts", {
    stubs: {
      "@supabase/ssr": {
        createBrowserClient: (url: string, llave: string, opciones: SupabaseClientOptions<"public">) => createClient(url, llave, {
          ...opciones,
          realtime: { ...opciones.realtime, transport: Enchufe as unknown as typeof WebSocket, vsn: "1.0.0" },
        }),
      },
    },
    globales: {
      fetch: async () => Response.json({ access_token: RENOVADO, refresh_token: "otro", expires_in: 3_600, token_type: "bearer", user: { id: "yo" } }),
    },
  });
  const cliente = clienteDeLaApp();
  mock.method(cliente.auth, "getSession", () => { mundo.lecturas += 1; return mundo.leer(); });
  const { canalesGestionados } = await cargarReal<Gestor>("lib/realtime/canales-gestionados.ts", {
    globales: { document: { visibilityState: "visible" } },
  });
  const gestor = canalesGestionados(cliente);

  return {
    mundo, cliente, entradas,
    abrir: (canal: string) => {
      const visto = { estado: "", llegaron: 0, pendiente: 0, quitar: () => {} };
      visto.quitar = gestor.registrar(canal, ({ vigente }) => cliente.channel(canal)
        .on("postgres_changes", { event: "*", schema: "public", table: "messages" }, () => { if (vigente()) visto.llegaron += 1; })
        .subscribe((estado) => { if (vigente()) visto.estado = estado; }), () => { visto.pendiente += 1; });
      return visto;
    },
    /** Alguien escribe en cada canal. */
    escriben: () => {
      const data = { type: "INSERT", schema: "public", table: "messages", commit_timestamp: "", columns: [], record: {}, errors: null };
      for (const [topic, pase] of pases) {
        if (pase === mundo.vigente) enchufes.at(-1)?.recibe({ topic, event: "postgres_changes", ref: null, payload: { ids: [1], data } });
      }
    },
    pasan: async (segundos: number) => {
      for (let n = 0; n <= segundos; n++) {
        if (n > 0) mock.timers.tick(1_000);
        for (let vuelta = 0; vuelta < 5; vuelta++) await new Promise((listo) => setImmediate(listo));
      }
    },
  };
}

test("aunque la sesión tarde en leerse, ningún canal entra antes que su pase", async () => {
  for (const [segundos, pendiente] of [[1, 0], [7, 1]] as const) {
    let llega = () => {};
    const sesion = new Promise<void>((listo) => { llega = listo; });
    const { abrir, entradas, escriben, pasan } = await conectar(() => sesion.then(con(PASE)));
    const contador = abrir("contador");
    await pasan(0);
    // El chat se abre después: con la conexión de los contadores ya hecha, su entrada saldría en ese momento.
    const chat = abrir("chat");
    await pasan(segundos);
    assert.deepEqual([entradas, chat.pendiente], [[], pendiente], `a los ${segundos} s`);
    llega();
    await pasan(0);
    assert.deepEqual(entradas, [["contador", PASE], ["chat", PASE]]);
    escriben();
    assert.deepEqual([contador.llegaron, chat.llegaron, chat.estado], [1, 1, "SUBSCRIBED"]);
    mock.timers.reset();
  }
});

test("si la sesión no se puede leer, el canal queda pendiente y entra solo en cuanto se lee", async () => {
  for (const [caso, falla, segundos] of [
    ["no contesta", NO_CONTESTA, 5],
    ["no se pudo renovar", NO_SE_RENUEVA, 1],
    ["no hay ninguna", SIN_SESION, 1],
  ] as const) {
    const { mundo, cliente, abrir, entradas, escriben, pasan } = await conectar(falla);
    const chat = abrir("chat");
    await pasan(segundos);
    assert.deepEqual([entradas, chat.pendiente], [[], 1], caso);
    mundo.leer = con(PASE);
    await pasan(4);
    assert.deepEqual(entradas, [["chat", PASE]], caso);
    escriben();
    assert.equal(chat.llegaron, 1, caso);

    // Al cerrar la sesión, supabase-js pone la llave pública: lo que se abra después espera a la sesión que sigue.
    mundo.leer = SIN_SESION;
    await cliente.realtime.setAuth();
    const otro = abrir("otro");
    await pasan(1);
    assert.deepEqual([entradas.length, otro.pendiente], [1, 1], caso);
    mundo.leer = con(PASE);
    await pasan(4);
    assert.deepEqual(entradas.slice(1), [["otro", PASE]], caso);
    mock.timers.reset();
  }
});

test("mientras no hay sesión pregunta cada vez más espaciado, y deja de hacerlo al quitar el canal", async () => {
  const { mundo, abrir, pasan } = await conectar(SIN_SESION);
  const chat = abrir("chat");
  await pasan(60);
  assert.equal(mundo.lecturas, 4, "al abrir, a los 4 s, a los 14 y a los 34");
  chat.quitar();
  await pasan(60);
  assert.equal(mundo.lecturas, 4);
});

test("al renovarse la sesión, el canal abierto toma el pase nuevo y sigue recibiendo", async () => {
  const { mundo, cliente, abrir, entradas, escriben, pasan } = await conectar(con(PASE));
  const chat = abrir("chat");
  await pasan(0);
  await cliente.auth.refreshSession({ refresh_token: "uno" });
  await pasan(0);
  mundo.vigente = RENOVADO;
  escriben();
  assert.deepEqual([chat.llegaron, chat.estado, entradas.length], [1, "SUBSCRIBED", 1]);
});

test("si la sesión no se pudo renovar, el canal abierto sigue con el pase que tenía", async () => {
  const { mundo, abrir, escriben, pasan } = await conectar(con(PASE));
  const chat = abrir("chat");
  await pasan(0);
  const antes = mundo.lecturas;
  mundo.leer = NO_SE_RENUEVA;
  await pasan(25);
  assert.equal(mundo.lecturas, antes + 1, "el latido vuelve a leer la sesión");
  escriben();
  assert.equal(chat.llegaron, 1);
});
