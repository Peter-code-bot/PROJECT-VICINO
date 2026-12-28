/**
 * Los contadores de mensajes y de avisos salen en todas las pantallas. Con mala señal se quedan con el número que
 * había, lo vuelven a pedir solos sin preguntar sin parar, y no detienen lo que la persona haga.
 */
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { cargarReal } from "../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../lib/pruebas/pintar-cliente";

type Contar = (userId: string, inicial: number) => { count: number };
interface Canal { cambio: () => void; estado: (estado: string) => void }
interface Pedido { ruta: string; cuando: number; contestar: (dice: object) => void }

const YO = "00000000-0000-4000-8000-00000000000a";
const OTRA = "00000000-0000-4000-8000-00000000000b";
const CONTADORES = [
  { archivo: "hooks/use-chat-unread-count.ts", hook: "useChatUnreadCount", accion: "getTotalUnreadChats", canal: "chat-unread-buyer" },
  { archivo: "hooks/use-notification-unread-count.ts", hook: "useNotificationUnreadCount", accion: "getTotalUnreadNotifications", canal: "notification-unread" },
] as const;

let ahora = 0;
afterEach(() => { mock.timers.reset(); ahora = 0; });

const respirar = async () => { for (let i = 0; i < 4; i++) await new Promise((listo) => setImmediate(listo)); };
/** De a poco, para que cada reloj que se pone por el camino también llegue a sonar. */
async function pasan(ms: number) {
  for (const hasta = ahora + ms; ahora < hasta;) { ahora += 100; mock.timers.tick(100); await respirar(); }
}

/** El hook, el gestor de canales, el camino y el reintento de verdad; React, Supabase y la red son dobles. */
async function preparar({ archivo, hook, canal }: (typeof CONTADORES)[number], acciones: object = {}) {
  const pintor = pintorDeCliente();
  const efectos = conEfectos(pintor.react);
  const canales = new Map<string, Canal>();
  const pedidos: Pedido[] = [];
  const releidas: string[] = [];
  const red: { contesta: (pedido: Pedido) => void; hay: boolean } = { contesta: () => {}, hay: true };
  const supabase = {
    getChannels: () => [],
    removeChannel: async () => "ok",
    realtime: { accessTokenValue: "pase", disconnect: () => {} },
    channel: (nombre: string) => {
      const datos: Canal = { cambio: () => {}, estado: () => {} };
      canales.set(nombre, datos);
      const este = {
        on: (_tipo: string, _escucha: object, cambio: () => void) => { datos.cambio = cambio; return este; },
        subscribe: (estado: (estado: string) => void) => { datos.estado = estado; return este; },
      };
      return este;
    },
  };
  const modulo = await cargarReal<Record<(typeof CONTADORES)[number]["hook"], Contar>>(archivo, {
    globales: {
      document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
      window: new EventTarget(),
      fetch: (ruta: string, { signal }: { signal: AbortSignal }) => new Promise<Response>((listo, falla) => {
        const pedido: Pedido = { ruta, cuando: ahora, contestar: (dice) => listo(Response.json(dice)) };
        pedidos.push(pedido);
        signal.addEventListener("abort", () => falla(signal.reason));
        if (red.hay) red.contesta(pedido); else falla(new TypeError("Failed to fetch"));
      }),
    },
    stubs: {
      react: efectos.react,
      "@/lib/supabase/client": { createClient: () => supabase },
      "@/lib/session-events": { invalidateSessionData: (que: string) => { releidas.push(que); } },
      "@/app/(marketplace)/chat/actions": acciones,
      "@/app/(marketplace)/notificaciones/actions": acciones,
    },
  });
  let quien: [string, number] = [YO, 3];
  const numero = () => { const { count } = pintor.montar(() => modulo[hook](...quien), {}).arbol() as { count: number }; efectos.correr(); return count; };
  return {
    pedidos, releidas, red, numero, salir: efectos.salir,
    /** El canal queda abierto: es cuando el contador se pide por primera vez. */
    conectar: async (userId = YO) => { quien = [userId, userId === YO ? 3 : 7]; numero(); await respirar(); canales.get(`${canal}:${userId}`)?.estado("SUBSCRIBED"); },
    cambia: () => canales.get(`${canal}:${quien[0]}`)?.cambio(),
    cambiarDeCuenta: () => { quien = [OTRA, 7]; return numero(); },
  };
}
const encender = () => mock.timers.enable({ apis: ["setTimeout"] });

for (const contador of CONTADORES) {
  const { accion } = contador;

  test(`${accion}: si se corta se queda el número que había, y se vuelve a pedir solo`, async () => {
    const c = await preparar(contador);
    encender();
    await c.conectar();
    await pasan(300);
    assert.deepEqual(c.pedidos.map(({ ruta }) => ruta), [`/api/segundo-plano/${accion}`]);
    await pasan(18_900);
    assert.deepEqual([c.numero(), c.pedidos.length], [3, 1]);
    await pasan(100);
    assert.equal(c.pedidos.length, 2, "cuatro segundos después de cortarse");
    c.pedidos[1]?.contestar({ count: 5, userId: YO, error: null });
    await pasan(60_000);
    assert.deepEqual([c.numero(), c.pedidos.length], [5, 2]);
  });

  test(`${accion}: sin red pregunta cada vez más espaciado, y al volver empieza de nuevo`, async () => {
    const c = await preparar(contador);
    encender();
    c.red.hay = false;
    await c.conectar();
    await pasan(100_000);
    assert.deepEqual(c.pedidos.map(({ cuando }) => cuando), [300, 4_300, 14_300, 34_300, 64_300, 94_300]);
    assert.equal(c.numero(), 3);
    c.red.hay = true;
    c.red.contesta = (pedido) => pedido.contestar({ count: 5, userId: YO, error: null });
    await pasan(30_000);
    assert.deepEqual([c.numero(), c.pedidos.length], [5, 7]);
    c.red.hay = false;
    c.cambia();
    await pasan(4_300);
    assert.deepEqual(c.pedidos.slice(7).map(({ cuando }) => cuando), [130_300, 134_300]);
  });

  test(`${accion}: un cambio que llega con la anterior colgada, o a punto de cortarse, no se pierde`, async () => {
    for (const [llega, sePide] of [[5_000, 15_300], [15_200, 15_500]] as const) {
      const c = await preparar(contador);
      encender();
      await c.conectar();
      await pasan(llega);
      c.cambia();
      // Contestan despacio: mientras, no se pide otra vez.
      await pasan(sePide + 10_000 - ahora);
      c.pedidos[1]?.contestar({ count: 8, userId: YO, error: null });
      await pasan(60_000);
      assert.deepEqual(c.pedidos.map(({ cuando }) => cuando), [300, sePide]);
      assert.equal(c.numero(), 8);
      // La lista de chats también se relee.
      assert.deepEqual(c.releidas, accion === "getTotalUnreadChats" ? ["/api/session/chats"] : []);
      mock.timers.reset();
      ahora = 0;
    }
  });

  test(`${accion}: lo que contesta otra cuenta se tira, y con un error de la base se espera al siguiente aviso`, async () => {
    for (const dice of [{ count: 9, userId: OTRA, error: null }, { count: 0, userId: null, error: "No se pudo actualizar el contador" }]) {
      const c = await preparar(contador);
      encender();
      c.red.contesta = (pedido) => pedido.contestar(dice);
      await c.conectar();
      await pasan(120_000);
      assert.deepEqual([c.numero(), c.pedidos.length], [3, 1]);
      c.red.contesta = (pedido) => pedido.contestar({ count: 4, userId: YO, error: null });
      c.cambia();
      await pasan(300);
      assert.deepEqual([c.numero(), c.pedidos.length], [4, 2]);
      mock.timers.reset();
      ahora = 0;
    }
  });

  test(`${accion}: al cambiar de cuenta se tira lo que venía de la anterior, conteste o se corte`, async () => {
    for (const contesta of [true, false]) {
      const c = await preparar(contador);
      encender();
      await c.conectar();
      await pasan(300);
      assert.equal(c.cambiarDeCuenta(), 7);
      c.red.contesta = (pedido) => pedido.contestar({ count: 2, userId: OTRA, error: null });
      await c.conectar(OTRA);
      await pasan(300);
      assert.deepEqual([c.numero(), c.pedidos.length], [2, 2]);
      if (contesta) c.pedidos[0]?.contestar({ count: 9, userId: YO, error: null });
      await pasan(60_000);
      assert.deepEqual([c.numero(), c.pedidos.length], [2, 2]);
      mock.timers.reset();
      ahora = 0;
    }
  });

  test(`${accion}: al salir de la pantalla no queda nada por pedir`, async () => {
    const c = await preparar(contador);
    encender();
    c.red.hay = false;
    await c.conectar();
    await pasan(300);
    c.salir();
    await pasan(120_000);
    assert.equal(c.pedidos.length, 1);
  });
}

/** Como Next: cada acción de servidor sale cuando termina la de antes, y no hay cómo cortarla. */
function filaDeNext() {
  let ultima: Promise<unknown> = Promise.resolve();
  return <Datos extends unknown[]>(accion: (...datos: Datos) => Promise<unknown>) => (...datos: Datos) => {
    const esta = ultima.then(() => accion(...datos));
    ultima = esta.catch(() => {});
    return esta;
  };
}

test("con los dos contadores colgados, un mensaje sale", async () => {
  const enFila = filaDeNext();
  const colgada = enFila(() => new Promise(() => {}));
  const salieron: string[] = [];
  const sendMessage = enFila(async (texto: string) => { salieron.push(texto); });
  const acciones = { getTotalUnreadChats: colgada, getTotalUnreadNotifications: colgada, sendMessage };
  const contadores = [await preparar(CONTADORES[0], acciones), await preparar(CONTADORES[1], acciones)];
  encender();
  for (const c of contadores) await c.conectar();
  await pasan(300);
  void sendMessage("Voy para allá");
  await respirar();
  assert.deepEqual(salieron, ["Voy para allá"]);
  assert.deepEqual(contadores.map((c) => c.pedidos.length), [1, 1], "los dos siguen esperando su respuesta");
});
