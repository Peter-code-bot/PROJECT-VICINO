/**
 * sondearCuentaDelChat, participaEnChat y abrirChatDeOtraCuenta: con que
 * cuenta dormida se abre /chat/<id> cuando la activa no participa, con
 * clientes, Realtime y llavero falsos. Nada sale a la red. rondaDelCascaron:
 * cuando el cascaron vuelve a intentarlo.
 * Spec: openspec/changes/chat-multicuentas/design.md, D9, D10 y D12; R30
 * (Realtime nunca se une como anonimo).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SesionDeCuentaNoDisponible } from "@/lib/cuentas/llavero";
import type { Database } from "@/types/database.types";
import type { DatosChat, ResultadoCargarChat } from "./cargar-chat";
import {
  abrirChatDeOtraCuenta,
  participaEnChat,
  rondaDelCascaron,
  sondearCuentaDelChat,
  type Candidata,
  type DepsAbrir,
  type Participacion,
} from "./sondear-cuenta";

const B = "bbbbbbbb-0000-4000-8000-00000000000b";
const C = "cccccccc-0000-4000-8000-00000000000c";
const D = "dddddddd-0000-4000-8000-00000000000d";
const CHAT = "eeeeeeee-0000-4000-8000-00000000000e";

const NO_ESTA: Error = new Error("No esta en la prueba");

/** Contesta como una tabla de respuestas por cuenta. */
function respuestas(tabla: Record<string, Participacion>): (userId: string) => Promise<Participacion> {
  return async (userId) => tabla[userId] ?? "no";
}

// ---------------------------------------------------------------------------
// sondearCuentaDelChat
// ---------------------------------------------------------------------------

test("sin pista encuentra a la que participa", async () => {
  const candidatas = [{ userId: B, ultimoUso: 2 }, { userId: C, ultimoUso: 1 }];
  const resultado = await sondearCuentaDelChat(candidatas, respuestas({ [B]: "no", [C]: "participa" }));
  assert.deepEqual(resultado, { estado: "encontrada", userId: C });
});

test("si participan dos, gana el ultimoUso más reciente", async () => {
  // La mas reciente va al final: no gana por el orden de la lista.
  const candidatas = [{ userId: B, ultimoUso: 1 }, { userId: C, ultimoUso: 3 }, { userId: D, ultimoUso: 2 }];
  const resultado = await sondearCuentaDelChat(candidatas, respuestas({ [B]: "participa", [C]: "participa", [D]: "participa" }));
  assert.deepEqual(resultado, { estado: "encontrada", userId: C });
});

test("todas no: nadie", async () => {
  const candidatas = [{ userId: B, ultimoUso: 2 }, { userId: C, ultimoUso: 1 }];
  assert.deepEqual(await sondearCuentaDelChat(candidatas, respuestas({ [B]: "no", [C]: "no" })), { estado: "nadie" });
  assert.deepEqual(await sondearCuentaDelChat([], respuestas({})), { estado: "nadie" });
});

test("ninguna participa y alguna dio error: error", async () => {
  const candidatas = [{ userId: B, ultimoUso: 2 }, { userId: C, ultimoUso: 1 }];
  assert.deepEqual(await sondearCuentaDelChat(candidatas, respuestas({ [B]: "error", [C]: "no" })), { estado: "error" });
  // Una pregunta que lanza cuenta como error, no tumba el sondeo.
  const lanza = async (userId: string): Promise<Participacion> => {
    if (userId === B) throw NO_ESTA;
    return "no";
  };
  assert.deepEqual(await sondearCuentaDelChat(candidatas, lanza), { estado: "error" });
});

test("sondea en paralelo", async () => {
  const llamadas: string[] = [];
  const contestar = new Map<string, (participacion: Participacion) => void>();
  const participa = (userId: string): Promise<Participacion> =>
    new Promise((resolver) => {
      llamadas.push(userId);
      contestar.set(userId, resolver);
    });
  const sondeo = sondearCuentaDelChat([{ userId: B, ultimoUso: 2 }, { userId: C, ultimoUso: 1 }], participa);
  await setImmediate();
  // Las dos preguntas salieron antes de que contestara ninguna.
  assert.deepEqual(llamadas, [B, C]);
  contestar.get(C)!("participa");
  contestar.get(B)!("no");
  assert.deepEqual(await sondeo, { estado: "encontrada", userId: C });
});

test("una cuenta que dio error no le quita el chat a otra que participa", async () => {
  const candidatas = [{ userId: B, ultimoUso: 2 }, { userId: C, ultimoUso: 1 }];
  const resultado = await sondearCuentaDelChat(candidatas, respuestas({ [B]: "error", [C]: "participa" }));
  assert.deepEqual(resultado, { estado: "encontrada", userId: C });
});

// ---------------------------------------------------------------------------
// Clientes falsos: la consulta de participacion y el Realtime de cada cuenta
// ---------------------------------------------------------------------------

interface ClienteFalso {
  supabase: SupabaseClient<Database>;
  /** from(chats), select(id), eq(id,<chat>), maybeSingle, setAuth(<argumentos>). */
  registro: string[];
  /** Lo que contesta maybeSingle. */
  fila: { data: unknown; error: unknown };
  /** Lo que deja setAuth() en accessTokenValue. */
  token: string | null;
  /** Corre al consultar la participacion (p. ej. el llavero que quita la cuenta). */
  alConsultar?: () => void;
  /** Corre dentro de setAuth (p. ej. el registro que suelta y recrea el cliente). */
  alAutenticar?: () => void;
}

const PARTICIPA = { data: { id: CHAT }, error: null };
const NO_PARTICIPA = { data: null, error: null };
const FALLA = { data: null, error: { message: "TypeError: fetch failed", code: "" } };

function clienteFalso(inicial: Partial<Pick<ClienteFalso, "fila" | "token" | "alConsultar" | "alAutenticar">> = {}): ClienteFalso {
  const falso: ClienteFalso = {
    supabase: null as unknown as SupabaseClient<Database>,
    registro: [],
    fila: inicial.fila ?? NO_PARTICIPA,
    token: inicial.token === undefined ? "jwt-de-la-cuenta" : inicial.token,
    alConsultar: inicial.alConsultar,
    alAutenticar: inicial.alAutenticar,
  };
  const realtime = {
    accessTokenValue: null as string | null,
    async setAuth(...argumentos: unknown[]): Promise<void> {
      falso.registro.push(`setAuth(${argumentos.length})`);
      realtime.accessTokenValue = falso.token;
      falso.alAutenticar?.();
    },
  };
  const consulta = {
    select(columnas: string) {
      falso.registro.push(`select(${columnas})`);
      return consulta;
    },
    eq(columna: string, valor: string) {
      falso.registro.push(`eq(${columna},${valor === CHAT ? "<chat>" : valor})`);
      return consulta;
    },
    async maybeSingle() {
      falso.registro.push("maybeSingle");
      falso.alConsultar?.();
      return falso.fila;
    },
  };
  falso.supabase = {
    realtime,
    from(tabla: string) {
      falso.registro.push(`from(${tabla})`);
      return consulta;
    },
  } as unknown as SupabaseClient<Database>;
  return falso;
}

// ---------------------------------------------------------------------------
// participaEnChat
// ---------------------------------------------------------------------------

test("participaEnChat: con fila participa, sin fila no, con error error", async () => {
  const conFila = clienteFalso({ fila: PARTICIPA });
  assert.equal(await participaEnChat(conFila.supabase, CHAT), "participa");
  assert.deepEqual(conFila.registro, ["from(chats)", "select(id)", "eq(id,<chat>)", "maybeSingle"]);
  assert.equal(await participaEnChat(clienteFalso({ fila: NO_PARTICIPA }).supabase, CHAT), "no");
  assert.equal(await participaEnChat(clienteFalso({ fila: FALLA }).supabase, CHAT), "error");
});

// ---------------------------------------------------------------------------
// abrirChatDeOtraCuenta
// ---------------------------------------------------------------------------

function datosDe(userId: string): DatosChat {
  return {
    chatId: CHAT,
    currentUserId: userId,
    isBuyer: true,
    otherUser: null,
    product: null,
    productRevision: 0,
    initialMessages: [],
    deletedAt: null,
  };
}

const abre = (userId: string): ResultadoCargarChat => ({ estado: "ok", datos: datosDe(userId) });
const ERROR_DE_CARGA: ResultadoCargarChat = { estado: "error", motivo: "chat" };

interface Escenario {
  /** Lo que devuelve dormidas() en cada momento; una prueba lo cambia para simular la boveda. */
  dormidas: Candidata[];
  pista: string | null;
  clientes: Map<string, ClienteFalso>;
  /** Lo que da cargarChat con cada cuenta. Sin entrada: no_encontrado. */
  cargas: Map<string, ResultadoCargarChat>;
  /** Lo que lanza el llavero con cada cuenta. Sin entrada: da un token. */
  llavero: Map<string, Error>;
  vigente: boolean;
  /** cliente:<id>, cargar:<id>, token:<id>, borrarPista. */
  registro: string[];
  /** Corre dentro de cargar, antes de contestar. */
  alCargar?: () => void;
  /** Corre dentro de token, antes de contestar. */
  alPedirToken?: () => void;
}

function escenario(parcial: Partial<Escenario>): Escenario {
  return {
    dormidas: [{ userId: B, ultimoUso: 2 }, { userId: C, ultimoUso: 1 }],
    pista: null,
    clientes: new Map(),
    cargas: new Map(),
    llavero: new Map(),
    vigente: true,
    registro: [],
    ...parcial,
  };
}

function depsDe(e: Escenario): DepsAbrir {
  return {
    chatId: CHAT,
    dormidas: () => e.dormidas,
    pista: e.pista,
    borrarPista: () => {
      e.registro.push("borrarPista");
    },
    cliente(userId) {
      e.registro.push(`cliente:${userId}`);
      const cliente = e.clientes.get(userId);
      if (!cliente) throw NO_ESTA;
      return cliente.supabase;
    },
    async cargar(ctx) {
      e.registro.push(`cargar:${ctx.userId}`);
      // cargarChat corre con el cliente de esa misma cuenta.
      assert.equal(ctx.supabase, e.clientes.get(ctx.userId)?.supabase);
      e.alCargar?.();
      return e.cargas.get(ctx.userId) ?? { estado: "no_encontrado" };
    },
    async token(userId) {
      e.registro.push(`token:${userId}`);
      e.alPedirToken?.();
      const error = e.llavero.get(userId);
      if (error) throw error;
      return "jwt-del-llavero";
    },
    vigente: () => e.vigente,
  };
}

test("con pista abre con esa cuenta sin sondear a nadie", async () => {
  const b = clienteFalso();
  const c = clienteFalso({ fila: PARTICIPA });
  const e = escenario({ pista: B, clientes: new Map([[B, b], [C, c]]), cargas: new Map([[B, abre(B)]]) });
  const resultado = await abrirChatDeOtraCuenta(depsDe(e));
  assert.equal(resultado.estado, "abierto");
  assert.ok(resultado.estado === "abierto" && resultado.userId === B && resultado.supabase === b.supabase);
  assert.equal(c.registro.length, 0, "C no se consulta");
  assert.ok(!e.registro.includes("borrarPista"));
});

test("con pista y no_encontrado borra la pista y sondea las demas", async () => {
  const b = clienteFalso();
  const c = clienteFalso({ fila: PARTICIPA });
  const e = escenario({ pista: B, clientes: new Map([[B, b], [C, c]]), cargas: new Map([[C, abre(C)]]) });
  const resultado = await abrirChatDeOtraCuenta(depsDe(e));
  assert.ok(resultado.estado === "abierto" && resultado.userId === C);
  assert.ok(e.registro.includes("borrarPista"));
  // B ya dijo que no esta en el chat: no se le vuelve a preguntar.
  assert.ok(!b.registro.includes("maybeSingle"));
});

test("la pista de una cuenta que ya no esta dormida se borra y se sondea", async () => {
  const c = clienteFalso({ fila: PARTICIPA });
  const e = escenario({ pista: D, clientes: new Map([[C, c]]), dormidas: [{ userId: C, ultimoUso: 1 }], cargas: new Map([[C, abre(C)]]) });
  const resultado = await abrirChatDeOtraCuenta(depsDe(e));
  assert.ok(resultado.estado === "abierto" && resultado.userId === C);
  assert.ok(e.registro.includes("borrarPista"));
  assert.ok(!e.registro.includes(`cargar:${D}`));
});

test("sin pista: sondea, abre la que participa y no borra nada", async () => {
  const b = clienteFalso({ fila: NO_PARTICIPA });
  const c = clienteFalso({ fila: PARTICIPA });
  const e = escenario({ clientes: new Map([[B, b], [C, c]]), cargas: new Map([[C, abre(C)]]) });
  const resultado = await abrirChatDeOtraCuenta(depsDe(e));
  assert.ok(resultado.estado === "abierto" && resultado.userId === C);
  assert.ok(resultado.estado === "abierto" && resultado.datos.currentUserId === C);
  assert.ok(!e.registro.includes("borrarPista"));
  assert.deepEqual(await abrirChatDeOtraCuenta(depsDe(escenario({ clientes: new Map([[B, b], [C, clienteFalso()]]) }))), {
    estado: "nadie",
  });
});

test("la cuenta que el llavero quita mientras se sondea cae del sondeo: nadie, no Reintentar", async () => {
  // B vencio: el llavero la saca de la boveda y su consulta vuelve con error.
  const e = escenario({});
  const b = clienteFalso({
    fila: FALLA,
    alConsultar: () => {
      e.dormidas = [{ userId: C, ultimoUso: 1 }];
    },
  });
  const c = clienteFalso({ fila: NO_PARTICIPA });
  e.clientes = new Map([[B, b], [C, c]]);
  assert.deepEqual(await abrirChatDeOtraCuenta(depsDe(e)), { estado: "nadie" });
  // Y si C si participa, el chat se abre con C.
  const e2 = escenario({});
  const b2 = clienteFalso({
    fila: FALLA,
    alConsultar: () => {
      e2.dormidas = [{ userId: C, ultimoUso: 1 }];
    },
  });
  e2.clientes = new Map([[B, b2], [C, clienteFalso({ fila: PARTICIPA })]]);
  e2.cargas = new Map([[C, abre(C)]]);
  const resultado = await abrirChatDeOtraCuenta(depsDe(e2));
  assert.ok(resultado.estado === "abierto" && resultado.userId === C);
});

test("una cuenta que falla sin salir de la boveda deja el error (Reintentar)", async () => {
  const e = escenario({ clientes: new Map([[B, clienteFalso({ fila: FALLA })], [C, clienteFalso({ fila: NO_PARTICIPA })]]) });
  assert.deepEqual(await abrirChatDeOtraCuenta(depsDe(e)), { estado: "error" });
});

test("cargarChat con error y el llavero bien: error, y la pista se queda para Reintentar", async () => {
  const e = escenario({ pista: B, clientes: new Map([[B, clienteFalso()], [C, clienteFalso({ fila: PARTICIPA })]]), cargas: new Map([[B, ERROR_DE_CARGA]]) });
  assert.deepEqual(await abrirChatDeOtraCuenta(depsDe(e)), { estado: "error" });
  assert.ok(e.registro.includes(`token:${B}`), "se pregunta al llavero por que fallo");
  assert.ok(!e.registro.includes("borrarPista"));
  assert.ok(!e.registro.includes(`cargar:${C}`));
});

test("si la que participa ya no abre el chat, se sigue con las demas", async () => {
  const e = escenario({
    clientes: new Map([[B, clienteFalso({ fila: PARTICIPA })], [C, clienteFalso({ fila: PARTICIPA })]]),
    cargas: new Map([[C, abre(C)]]),
  });
  const resultado = await abrirChatDeOtraCuenta(depsDe(e));
  assert.ok(resultado.estado === "abierto" && resultado.userId === C);
  assert.ok(e.registro.indexOf(`cargar:${B}`) < e.registro.indexOf(`cargar:${C}`));
});

/** Cuantas veces se le pregunto a esa cuenta si participa (una consulta por pregunta). */
function preguntas(cliente: ClienteFalso): number {
  return cliente.registro.filter((paso) => paso === "maybeSingle").length;
}

const TRES_DORMIDAS: Candidata[] = [
  { userId: B, ultimoUso: 3 },
  { userId: C, ultimoUso: 2 },
  { userId: D, ultimoUso: 1 },
];

test("si la ganadora no abre, la vuelta nueva no le pregunta otra vez a la que dijo que no", async () => {
  // B gana (ultimoUso mas reciente) pero el chat ya no aparece con ella.
  const b = clienteFalso({ fila: PARTICIPA });
  const c = clienteFalso({ fila: NO_PARTICIPA });
  const d = clienteFalso({ fila: PARTICIPA });
  const e = escenario({ dormidas: TRES_DORMIDAS, clientes: new Map([[B, b], [C, c], [D, d]]), cargas: new Map([[D, abre(D)]]) });
  const resultado = await abrirChatDeOtraCuenta(depsDe(e));
  assert.ok(resultado.estado === "abierto" && resultado.userId === D);
  assert.deepEqual([preguntas(b), preguntas(c), preguntas(d)], [1, 1, 2]);
});

test("si una cuenta sale de la boveda en el sondeo, la vuelta nueva no le pregunta otra vez a la que dijo que no", async () => {
  const e = escenario({ dormidas: TRES_DORMIDAS });
  // B vencio: el llavero la saca de la boveda y su consulta vuelve con error.
  const b = clienteFalso({
    fila: FALLA,
    alConsultar: () => {
      e.dormidas = TRES_DORMIDAS.filter((cuenta) => cuenta.userId !== B);
    },
  });
  const c = clienteFalso({ fila: NO_PARTICIPA });
  // D fallo por la red la primera vez; a la segunda contesta.
  const d: ClienteFalso = clienteFalso({
    fila: FALLA,
    alConsultar: () => {
      if (preguntas(d) > 1) d.fila = PARTICIPA;
    },
  });
  e.clientes = new Map([[B, b], [C, c], [D, d]]);
  e.cargas = new Map([[D, abre(D)]]);
  const resultado = await abrirChatDeOtraCuenta(depsDe(e));
  assert.ok(resultado.estado === "abierto" && resultado.userId === D);
  assert.deepEqual([preguntas(b), preguntas(c), preguntas(d)], [1, 1, 2]);
});

// ---------------------------------------------------------------------------
// R30: Realtime de la otra cuenta nunca se une como anonimo
// ---------------------------------------------------------------------------

test("R30: monta solo despues de setAuth() sin argumentos y con token en Realtime", async () => {
  const b = clienteFalso({ token: "jwt-de-b" });
  const e = escenario({ pista: B, clientes: new Map([[B, b]]), cargas: new Map([[B, abre(B)]]) });
  const resultado = await abrirChatDeOtraCuenta(depsDe(e));
  assert.ok(resultado.estado === "abierto" && resultado.supabase === b.supabase);
  // Sin argumento: Realtime vuelve a pedir el token al callback del llavero en cada latido.
  assert.deepEqual(b.registro, ["setAuth(0)"]);
  const realtime = (b.supabase as unknown as { realtime: { accessTokenValue: string | null } }).realtime;
  assert.equal(realtime.accessTokenValue, "jwt-de-b");
});

test("R30: sin token en Realtime y la cuenta vencida, cae del sondeo y se abre con otra", async () => {
  const b = clienteFalso({ token: null });
  const c = clienteFalso({ fila: PARTICIPA, token: "jwt-de-c" });
  const e = escenario({
    pista: B,
    clientes: new Map([[B, b], [C, c]]),
    cargas: new Map([[B, abre(B)], [C, abre(C)]]),
    llavero: new Map([[B, new SesionDeCuentaNoDisponible("vencida")]]),
  });
  const resultado = await abrirChatDeOtraCuenta(depsDe(e));
  assert.ok(resultado.estado === "abierto" && resultado.userId === C && resultado.supabase === c.supabase);
  assert.ok(e.registro.includes("borrarPista"));
});

test("R30: sin token en Realtime y la cuenta fuera, cae del sondeo: nadie", async () => {
  const e = escenario({
    pista: B,
    dormidas: [{ userId: B, ultimoUso: 2 }],
    clientes: new Map([[B, clienteFalso({ token: null })]]),
    cargas: new Map([[B, abre(B)]]),
    llavero: new Map([[B, new SesionDeCuentaNoDisponible("fuera")]]),
  });
  assert.deepEqual(await abrirChatDeOtraCuenta(depsDe(e)), { estado: "nadie" });
});

test("R30: sin token en Realtime y sin red, error con Reintentar", async () => {
  // «activa» ya no esta aqui: tiene su propio resultado (abajo, «la cuenta ya es la de la cookie»).
  for (const estado of ["sin_red", "en_cambio"] as const) {
    const e = escenario({
      pista: B,
      clientes: new Map([[B, clienteFalso({ token: null })], [C, clienteFalso({ fila: PARTICIPA })]]),
      cargas: new Map([[B, abre(B)]]),
      llavero: new Map([[B, new SesionDeCuentaNoDisponible(estado)]]),
    });
    assert.deepEqual(await abrirChatDeOtraCuenta(depsDe(e)), { estado: "error" }, estado);
    assert.ok(!e.registro.includes("borrarPista"), estado);
  }
});

test("R30: si el cliente de la cuenta cambio durante setAuth, no monta con el viejo", async () => {
  const e = escenario({ pista: B, cargas: new Map([[B, abre(B)]]) });
  const nuevo = clienteFalso();
  const viejo = clienteFalso({
    alAutenticar: () => {
      e.clientes.set(B, nuevo);
    },
  });
  e.clientes = new Map([[B, viejo]]);
  // El llavero da token: no es que la cuenta se fuera, es un error con Reintentar.
  assert.deepEqual(await abrirChatDeOtraCuenta(depsDe(e)), { estado: "error" });
  assert.deepEqual(nuevo.registro, [], "el cliente nuevo no se usa sin pasar por setAuth");
});

// ---------------------------------------------------------------------------
// La cuenta ya es la de la cookie: se cambio a ella en otra pestaña. El
// llavero no la renueva («activa») y cada «Reintentar» volveria a fallar: el
// cascaron pregunta de quien es la sesion y recarga la pagina normal.
// ---------------------------------------------------------------------------

test("R30: sin token en Realtime y la cuenta ya es la de la cookie: «activa» con esa cuenta, no Reintentar", async () => {
  const e = escenario({
    pista: B,
    clientes: new Map([[B, clienteFalso({ token: null })], [C, clienteFalso({ fila: PARTICIPA })]]),
    cargas: new Map([[B, abre(B)], [C, abre(C)]]),
    llavero: new Map([[B, new SesionDeCuentaNoDisponible("activa")]]),
  });
  assert.deepEqual(await abrirChatDeOtraCuenta(depsDe(e)), { estado: "activa", userId: B });
  // La pista se queda (de vuelta en la otra cuenta, el chat sigue siendo de B)
  // y no se abre con otra cuenta: el chat es de la que ya tiene la sesion.
  assert.ok(!e.registro.includes("borrarPista"));
  assert.ok(!e.registro.includes(`cargar:${C}`));
});

test("con pista y cargarChat con error: si la cuenta ya es la de la cookie, «activa»", async () => {
  const e = escenario({
    pista: B,
    clientes: new Map([[B, clienteFalso()], [C, clienteFalso({ fila: PARTICIPA })]]),
    cargas: new Map([[B, ERROR_DE_CARGA]]),
    llavero: new Map([[B, new SesionDeCuentaNoDisponible("activa")]]),
  });
  assert.deepEqual(await abrirChatDeOtraCuenta(depsDe(e)), { estado: "activa", userId: B });
});

test("sin pista: la cuenta cuya consulta falla porque ya es la de la cookie da «activa», no Reintentar", async () => {
  const e = escenario({
    clientes: new Map([[B, clienteFalso({ fila: FALLA })], [C, clienteFalso({ fila: NO_PARTICIPA })]]),
    llavero: new Map([[B, new SesionDeCuentaNoDisponible("activa")]]),
  });
  assert.deepEqual(await abrirChatDeOtraCuenta(depsDe(e)), { estado: "activa", userId: B });
  // Solo se le pregunta al llavero por las que fallaron.
  assert.ok(e.registro.includes(`token:${B}`));
  assert.ok(!e.registro.includes(`token:${C}`));
});

test("sin pista: la que participa y no abre porque ya es la de la cookie da «activa»", async () => {
  const e = escenario({
    clientes: new Map([[B, clienteFalso({ fila: PARTICIPA })], [C, clienteFalso({ fila: NO_PARTICIPA })]]),
    cargas: new Map([[B, ERROR_DE_CARGA]]),
    llavero: new Map([[B, new SesionDeCuentaNoDisponible("activa")]]),
  });
  assert.deepEqual(await abrirChatDeOtraCuenta(depsDe(e)), { estado: "activa", userId: B });
});

test("sin pista: una consulta que falla con el llavero bien sigue siendo «Reintentar»", async () => {
  // Sin red para la consulta, pero el token esta: no es la de la cookie.
  const e = escenario({ clientes: new Map([[B, clienteFalso({ fila: FALLA })], [C, clienteFalso({ fila: NO_PARTICIPA })]]) });
  assert.deepEqual(await abrirChatDeOtraCuenta(depsDe(e)), { estado: "error" });
  assert.ok(e.registro.includes(`token:${B}`), "se pregunta al llavero por que fallo");
});

test("sin pista: si el cascaron deja de esperar mientras se pregunta al llavero, se cancela", async () => {
  const e = escenario({
    clientes: new Map([[B, clienteFalso({ fila: FALLA })], [C, clienteFalso({ fila: NO_PARTICIPA })]]),
    llavero: new Map([[B, new SesionDeCuentaNoDisponible("activa")]]),
  });
  e.alPedirToken = () => {
    e.vigente = false;
  };
  assert.deepEqual(await abrirChatDeOtraCuenta(depsDe(e)), { estado: "cancelado" });
});

test("si el cascaron ya no espera, se detiene sin pedir mas clientes ni tocar Realtime", async () => {
  const b = clienteFalso();
  const e = escenario({ pista: B, clientes: new Map([[B, b]]), cargas: new Map([[B, abre(B)]]) });
  e.alCargar = () => {
    e.vigente = false;
  };
  assert.deepEqual(await abrirChatDeOtraCuenta(depsDe(e)), { estado: "cancelado" });
  assert.deepEqual(e.registro, [`cliente:${B}`, `cargar:${B}`]);
  assert.deepEqual(b.registro, []);
});

// ---------------------------------------------------------------------------
// rondaDelCascaron
// ---------------------------------------------------------------------------

test("sin el chat abierto, una cuenta que sale de la boveda es otra ronda: no se queda en Reintentar", () => {
  const conB = rondaDelCascaron(null, 0, [B, C]);
  assert.notEqual(rondaDelCascaron(null, 0, [C]), conB, "sin B se vuelve a sondear");
  assert.notEqual(rondaDelCascaron(null, 1, [B, C]), conB, "«Reintentar» es otra ronda");
  assert.equal(rondaDelCascaron(null, 0, [C, B]), conB, "el orden de la boveda no es otra ronda");
});

test("con el chat abierto, la ronda es la que lo abrio aunque cambien las dormidas", () => {
  const abierta = rondaDelCascaron(null, 0, [B, C]);
  assert.equal(rondaDelCascaron(abierta, 0, [B]), abierta);
  assert.equal(rondaDelCascaron(abierta, 0, [B, C, D]), abierta);
  assert.equal(rondaDelCascaron(abierta, 0, []), abierta);
});
