/** Las ventas del chat con poca señal: se recuperan solas, y mientras tanto la tarjeta solo dice lo que se sabe. */
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { SESION_CERRADA } from "../lib/auth/aviso-de-cierre";
import type { ChatOperation } from "../lib/chat/operations";
import { cargarReal } from "../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../lib/pruebas/pintar-cliente";

type Hook = typeof import("./use-chat-operations");
type Pagina = { items: ChatOperation[]; nextCursor: null; error?: string; sinAcceso?: boolean };
interface Mundo {
  /** Una vuelta pide primero la lista, sin `ids`, y luego las ventas que ya conocía. */
  leer: (ids?: string[]) => Promise<Pagina>;
  confirmar: () => Promise<{ success?: boolean; error?: string; code?: string }>;
  permitido: boolean;
  /** Vueltas que se han pedido. */
  lecturas: number;
  /** Las consultas que se cortaron antes de que contestaran. */
  cortadas: number;
}

const VENTA = "00000000-0000-4000-8000-000000000001";
const SIN_MENSAJES: string[] = [];
const SIN_COMPROBAR = "No se pudo comprobar el estado. Reintenta.";
const NO_SE_SABE = "No sabemos si tu respuesta llegó. Seguimos revisando.";
const SE_CORTA = () => Promise.reject(new TypeError("Failed to fetch"));
const NO_CONTESTA = () => new Promise<never>(() => {});

const venta = (extra: Partial<ChatOperation> = {}): ChatOperation => ({
  id: VENTA, intentMessageId: null, saleId: VENTA, status: "accepted", source: "purchase",
  productId: null, title: "Taza", kind: "product", price: 100, quantity: 1, notes: null,
  buyerId: "00000000-0000-4000-8000-00000000000b", sellerId: "00000000-0000-4000-8000-00000000000c",
  initiatedBy: "00000000-0000-4000-8000-00000000000c", buyerConfirmed: false, sellerConfirmed: true,
  createdAt: "2026-12-22T15:00:00.000Z", completedAt: null, cancelledAt: null, cancelReason: null, product: null,
  canRespond: false, canConfirm: true, canReject: true, ...extra,
});
const CONFIRMADA = venta({ buyerConfirmed: true, canConfirm: false, canReject: false });

afterEach(() => mock.timers.reset());

/** El chat abierto con una venta por confirmar, ya leída. `mundo` es lo que contesta el servidor desde ahí. */
async function abrirChat() {
  const mundo: Mundo = {
    leer: async () => ({ items: [venta()], nextCursor: null }),
    confirmar: async () => ({ success: true }),
    permitido: true,
    lecturas: 0,
    cortadas: 0,
  };
  const red = (ruta: string, { body, signal }: { body: string; signal: AbortSignal }) => new Promise((contesta, falla) => {
    assert.equal(ruta, "/api/chat/operaciones");
    const { ids } = JSON.parse(body) as { ids?: string[] };
    if (!ids) mundo.lecturas += 1;
    let enCamino = true;
    signal.addEventListener("abort", () => {
      if (enCamino) mundo.cortadas += 1;
      falla(new DOMException("signal is aborted without reason", "AbortError"));
    });
    void mundo.leer(ids).then((pagina) => contesta({ ok: true, json: async () => pagina }), falla).finally(() => { enCamino = false; });
  });
  const documento = Object.assign(new EventTarget(), { visibilityState: "visible", cookie: "" });
  const ventana = Object.assign(new EventTarget(), { location: { protocol: "https:" } });
  const pintor = pintorDeCliente();
  const { react, correr, salir } = conEfectos(pintor.react);
  const { useChatOperations } = await cargarReal<Hook>("hooks/use-chat-operations.ts", {
    stubs: { react, "@/app/(marketplace)/chat/actions": { confirmSale: () => mundo.confirmar() } },
    globales: { window: ventana, document: documento, fetch: red },
  });
  mock.timers.enable({ apis: ["setTimeout"] });
  const Chat = () => useChatOperations("c1", SIN_MENSAJES, null, mundo.permitido);
  const pantalla = pintor.montar(Chat, undefined);
  const chat = () => {
    const visto = pantalla.arbol() as ReturnType<Hook["useChatOperations"]>;
    correr();
    return visto;
  };
  const pasan = async (segundos: number) => {
    mock.timers.tick(segundos * 1_000);
    for (let n = 0; n < 5; n++) await new Promise((listo) => setImmediate(listo));
  };
  chat();
  await pasan(0);
  const abierto = {
    mundo, documento, ventana, chat, salir, pasan,
    confirmar: () => chat().mutate(venta(), "confirm"),
    /** Lo que dice la tarjeta, y si sus botones se pueden tocar. */
    tarjeta: () => ({ dice: chat().errorFor(venta()), lista: chat().ready }),
  };
  assert.deepEqual(abierto.tarjeta(), { dice: undefined, lista: true });
  mundo.lecturas = 0;
  return abierto;
}

test("se corta al confirmar: el chat vuelve a preguntar solo, cada vez más espaciado, hasta saber en qué quedó", async () => {
  const { mundo, tarjeta, confirmar, pasan, chat } = await abrirChat();
  mundo.leer = SE_CORTA;
  mundo.confirmar = SE_CORTA;
  assert.equal(await confirmar(), false);
  assert.deepEqual(tarjeta(), { dice: NO_SE_SABE, lista: false });
  assert.equal(chat().error, SIN_COMPROBAR);
  assert.equal(mundo.lecturas, 1);

  let hechas = 1;
  for (const pausa of [4, 10, 20, 30]) {
    await pasan(pausa - 1);
    assert.equal(mundo.lecturas, hechas, `antes de ${pausa} s`);
    await pasan(1);
    hechas += 1;
    assert.equal(mundo.lecturas, hechas, `a los ${pausa} s`);
    assert.deepEqual(tarjeta(), { dice: NO_SE_SABE, lista: false });
  }

  mundo.leer = async () => ({ items: [venta()], nextCursor: null });
  await pasan(30);
  assert.deepEqual(tarjeta(), { dice: "Tu respuesta no aparece guardada. Puedes repetirla: no se duplica.", lista: true });
  assert.equal(chat().error, null);
  const alVolver = mundo.lecturas;
  await pasan(600);
  assert.equal(mundo.lecturas, alVolver, "con la venta al día ya no pregunta");

  // Otro corte: el botón se apaga, y la tarjeta deja de decir que se puede repetir.
  mundo.leer = SE_CORTA;
  await chat().refresh();
  assert.deepEqual(tarjeta(), { dice: "Tu respuesta no aparece guardada. Podrás repetirla cuando vuelva la señal.", lista: false });
  mundo.leer = async () => ({ items: [CONFIRMADA], nextCursor: null });
  await pasan(4);
  assert.deepEqual(tarjeta(), { dice: undefined, lista: true }, "sí había quedado: no hay nada que decir");
});

test("si la respuesta sí quedó pero no se pudo volver a leer la venta, lo dice y luego se actualiza sola", async () => {
  const { mundo, tarjeta, confirmar, pasan } = await abrirChat();
  mundo.leer = SE_CORTA;
  await confirmar();
  assert.deepEqual(tarjeta(), { dice: "Tu respuesta quedó guardada. Falta que la venta se actualice en esta pantalla.", lista: false });
  mundo.leer = async () => ({ items: [CONFIRMADA], nextCursor: null });
  await pasan(4);
  assert.deepEqual(tarjeta(), { dice: undefined, lista: true });
});

test("lo que ya venía en camino no cuenta como comprobado: la lectura que vale empieza después del intento", async () => {
  for (const caso of ["salió antes de tocar", "salió mientras se guardaba"]) {
    const { mundo, tarjeta, confirmar, pasan, chat } = await abrirChat();
    let contestar = () => {};
    let cortar = () => {};
    const enCamino = new Promise<void>((listo) => { contestar = listo; });
    mundo.leer = async (ids) => {
      if (!ids && mundo.lecturas > 1) return SE_CORTA();
      await enCamino;
      return { items: [venta()], nextCursor: null };
    };
    mundo.confirmar = () => new Promise((_, falla) => { cortar = () => falla(new TypeError("Failed to fetch")); });
    let intento: Promise<boolean> | undefined;
    const pasos = [() => void chat().refresh(), () => { intento = confirmar(); }];
    for (const paso of caso === "salió antes de tocar" ? pasos : pasos.toReversed()) {
      paso();
      await pasan(0);
    }
    cortar();
    await pasan(0);
    contestar();
    await intento;
    assert.equal(mundo.lecturas, 2, caso);
    assert.deepEqual(tarjeta(), { dice: NO_SE_SABE, lista: false }, caso);
    mock.timers.reset();
  }
});

test("cuando el servidor contesta que no, dice por qué; si él tampoco supo si quedó, no lo da por perdido", async () => {
  for (const [respuesta, dice] of [
    [{ error: "Esta confirmación ya no está pendiente. Actualiza el chat.", code: "CONFIRMATION_CLOSED" }, "Esta confirmación ya no está pendiente. Actualiza el chat."],
    [{ error: "No se pudo comprobar el resultado. Reintenta el mismo envío.", code: "UNAVAILABLE" }, NO_SE_SABE],
  ] as const) {
    const { mundo, tarjeta, confirmar } = await abrirChat();
    mundo.leer = SE_CORTA;
    mundo.confirmar = async () => respuesta;
    await confirmar();
    assert.deepEqual(tarjeta(), { dice, lista: false });
    mock.timers.reset();
  }
});

test("el intento solo no se encima con otra consulta, y la que no contesta se corta a los 15 s", async () => {
  const { mundo, tarjeta, pasan, chat } = await abrirChat();
  mundo.leer = SE_CORTA;
  await chat().refresh();
  await pasan(3);
  mundo.leer = NO_CONTESTA;
  void chat().refresh();
  await pasan(0);
  assert.equal(mundo.lecturas, 2);
  await pasan(14);
  assert.deepEqual([mundo.lecturas, mundo.cortadas], [2, 0], "hay una en camino: no sale otra");
  await pasan(1);
  assert.equal(mundo.cortadas, 1);
  assert.deepEqual([chat().error, tarjeta().lista], [SIN_COMPROBAR, false]);
  await pasan(9);
  assert.equal(mundo.lecturas, 2);
  await pasan(1);
  assert.equal(mundo.lecturas, 3, "la pausa siguiente se cuenta desde que se cortó");
});

test("«Actualizar operaciones» no espera a la consulta que se quedó colgada, y al salir del chat también se corta", async () => {
  const { mundo, tarjeta, pasan, chat, salir } = await abrirChat();
  mundo.leer = SE_CORTA;
  await chat().refresh();
  mundo.leer = NO_CONTESTA;
  await pasan(4);
  assert.deepEqual([mundo.lecturas, mundo.cortadas], [2, 0]);

  mundo.leer = async () => ({ items: [venta()], nextCursor: null });
  chat().actualizar();
  await pasan(0);
  assert.deepEqual([mundo.lecturas, mundo.cortadas], [3, 1], "pregunta otra vez en ese momento");
  assert.deepEqual([chat().error, tarjeta().lista], [null, true]);
  await pasan(600);
  assert.equal(mundo.lecturas, 3, "y el intento que dejó puesto el corte ya no hace falta");

  mundo.leer = NO_CONTESTA;
  void chat().refresh();
  await pasan(0);
  salir();
  await pasan(0);
  assert.deepEqual([mundo.lecturas, mundo.cortadas], [4, 2]);
});

test("con la pantalla tapada no pregunta, y al salir del chat o perder el permiso tampoco", async () => {
  const tapado = await abrirChat();
  tapado.mundo.leer = SE_CORTA;
  await tapado.chat().refresh();
  tapado.documento.visibilityState = "hidden";
  await tapado.pasan(600);
  assert.equal(tapado.mundo.lecturas, 1);
  tapado.documento.visibilityState = "visible";
  tapado.documento.dispatchEvent(new Event("visibilitychange"));
  await tapado.pasan(0);
  assert.equal(tapado.mundo.lecturas, 2, "al volver pregunta de una vez");
  tapado.salir();
  await tapado.pasan(600);
  assert.equal(tapado.mundo.lecturas, 2, "ya salió del chat");
  mock.timers.reset();

  const negado = await abrirChat();
  negado.mundo.leer = SE_CORTA;
  await negado.chat().refresh();
  negado.mundo.permitido = false;
  negado.chat();
  await negado.pasan(600);
  assert.equal(negado.mundo.lecturas, 1);
});

test("si preguntar otra vez no sirve, no insiste ni dice que sigue revisando", async () => {
  for (const [caso, error, recuerda] of [
    ["ya no puede leer el chat", "No se pudieron consultar las operaciones. Reintenta.", /^$/],
    // La pantalla de entrar tiene que poder decir por qué se llegó a ella.
    ["la sesión se cerró en otro teléfono", SESION_CERRADA, /^vicino_cierre=fuera;/],
  ] as const) {
    const { mundo, documento, ventana, tarjeta, confirmar, pasan, chat } = await abrirChat();
    mundo.leer = async () => ({ items: [], nextCursor: null, error, sinAcceso: true });
    mundo.confirmar = SE_CORTA;
    await confirmar();
    assert.deepEqual(tarjeta(), { dice: undefined, lista: false }, caso);
    assert.equal(chat().error, error, caso);
    assert.match(documento.cookie, recuerda, caso);
    await pasan(600);
    assert.equal(mundo.lecturas, 1, caso);

    // Entró en otra pestaña y regresa a esta.
    mundo.leer = async () => ({ items: [venta()], nextCursor: null });
    ventana.dispatchEvent(new Event("focus"));
    await pasan(0);
    assert.deepEqual([chat().error, tarjeta().lista], [null, true], caso);
    mock.timers.reset();
  }
});
