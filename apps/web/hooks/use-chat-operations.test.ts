/** Las ventas del chat con poca señal: se recuperan solas, y mientras tanto la tarjeta solo dice lo que se sabe. */
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { SESION_CERRADA } from "../lib/auth/aviso-de-cierre";
import { CHAT_CERRADO, type ChatOperation, type OperationCursor } from "../lib/chat/operations";
import { cargarReal } from "../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../lib/pruebas/pintar-cliente";

type Hook = typeof import("./use-chat-operations");
type Pagina = { items: ChatOperation[]; nextCursor: OperationCursor | null; error?: string; sinAcceso?: boolean; porCancelar?: ChatOperation | null };
interface Mundo {
  /** Una vuelta pide primero la lista, sin `ids`, y luego las ventas que ya conocía. Con `cursor`, la página que sigue. */
  leer: (ids?: string[], cursor?: OperationCursor) => Promise<Pagina>;
  confirmar: () => Promise<{ success?: boolean; error?: string; code?: string }>;
  /** La ruta falla: lo que mande no es una respuesta. */
  falla: boolean;
  permitido: boolean;
  /** Lo que se ha mandado contestar. */
  respuestas: object[];
  /** Las veces que pidió la pantalla a la que se llega al salir del chat. */
  avisos: number;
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
async function abrirChat(primera: Partial<Pagina> = {}) {
  const mundo: Mundo = {
    leer: async () => ({ items: [venta()], nextCursor: null, ...primera }),
    confirmar: async () => ({ success: true }),
    falla: false,
    permitido: true,
    respuestas: [],
    avisos: 0,
    lecturas: 0,
    cortadas: 0,
  };
  const red = (ruta: string, { method, body, signal }: { method: string; body: string; signal: AbortSignal }) => new Promise((contesta, falla) => {
    assert.equal(ruta, "/api/chat/operaciones");
    const pedido = JSON.parse(body) as { ids?: string[]; cursor?: OperationCursor };
    const responde = method === "PATCH";
    if (responde) mundo.respuestas.push(pedido);
    else if (!pedido.ids && !pedido.cursor) mundo.lecturas += 1;
    let enCamino = true;
    signal.addEventListener("abort", () => {
      if (enCamino) mundo.cortadas += 1;
      falla(new DOMException("signal is aborted without reason", "AbortError"));
    });
    const dice: Promise<object> = responde ? mundo.confirmar() : mundo.leer(pedido.ids, pedido.cursor);
    void dice.then((cuerpo) => contesta({ ok: !mundo.falla, json: async () => cuerpo }), falla).finally(() => { enCamino = false; });
  });
  const documento = Object.assign(new EventTarget(), { visibilityState: "visible", cookie: "" });
  const ventana = Object.assign(new EventTarget(), { location: { protocol: "https:" } });
  const pintor = pintorDeCliente();
  const { react, correr, salir } = conEfectos(pintor.react);
  const { useChatOperations } = await cargarReal<Hook>("hooks/use-chat-operations.ts", {
    stubs: { react },
    globales: { window: ventana, document: documento, fetch: red },
  });
  mock.timers.enable({ apis: ["setTimeout"] });
  const Chat = () => useChatOperations("c1", SIN_MENSAJES, null, mundo.permitido, () => { mundo.avisos += 1; });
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
type Abierto = Awaited<ReturnType<typeof abrirChat>>;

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

test("si la ruta falla, lo que mande no cuenta como respuesta: se lee en qué quedó la venta", async () => {
  const { mundo, tarjeta, confirmar, pasan } = await abrirChat();
  mundo.falla = true;
  assert.equal(await confirmar(), false);
  assert.deepEqual(tarjeta(), { dice: NO_SE_SABE, lista: false });
  mundo.falla = false;
  await pasan(4);
  assert.deepEqual(tarjeta(), { dice: "Tu respuesta no aparece guardada. Puedes repetirla: no se duplica.", lista: true });
});

test("una respuesta colgada se suelta a los 20 s y se lee en qué quedó; mientras tanto, tocar otra vez no manda otra", async () => {
  for (const [quedo, dice] of [
    [CONFIRMADA, undefined],
    [venta(), "Tu respuesta no aparece guardada. Puedes repetirla: no se duplica."],
  ] as const) {
    const { mundo, tarjeta, confirmar, pasan, chat } = await abrirChat();
    mundo.confirmar = NO_CONTESTA;
    mundo.leer = async () => ({ items: [quedo], nextCursor: null });
    const intento = confirmar();
    assert.equal(await confirmar(), false);
    await pasan(19);
    assert.deepEqual(mundo.respuestas, [{ accion: "confirm", solicitud: null, venta: VENTA }], "una sola");
    assert.deepEqual([chat().isPending(venta()), mundo.cortadas, mundo.lecturas], [true, 0, 0]);
    await pasan(1);
    assert.equal(await intento, false);
    assert.deepEqual([chat().isPending(venta()), mundo.cortadas, mundo.lecturas], [false, 1, 1]);
    assert.deepEqual(tarjeta(), { dice, lista: true });
    mock.timers.reset();
  }
});

test("contestar no vuelve a pedir ninguna pantalla con el chat abierto; al salir, la que sigue se pide una sola vez", async () => {
  const { mundo, confirmar, pasan, chat, salir } = await abrirChat();
  assert.equal(await confirmar(), true);
  await chat().refresh();
  await pasan(600);
  assert.equal(mundo.avisos, 0, "si esa petición se corta, el chat se recarga entero");
  salir();
  assert.equal(mundo.avisos, 1);
  await pasan(600);
  assert.equal(mundo.avisos, 1);
});

test("si salió del chat antes de que contestara, la pantalla que ya ve se pide cuando contesta", async () => {
  const { mundo, chat, confirmar, pasan, salir } = await abrirChat();
  let contestar = () => {};
  mundo.confirmar = () => new Promise((listo) => { contestar = () => listo({ success: true }); });
  const intento = confirmar();
  await pasan(0);
  mundo.leer = SE_CORTA;
  await chat().refresh();
  salir();
  await pasan(0);
  assert.equal(mundo.avisos, 0, "todavía no hay nada nuevo que enseñar");
  contestar();
  await intento;
  assert.equal(mundo.avisos, 1);
});

test("al salir no se pide nada si no contestó, o si lo último que pidió no llegó", async () => {
  const sinLectura = async ({ mundo, confirmar }: Abierto) => { mundo.leer = SE_CORTA; await confirmar(); };
  const sinRespuesta = async (abierto: Abierto) => { abierto.mundo.confirmar = SE_CORTA; await sinLectura(abierto); };
  const saleEnMedio = async ({ mundo, confirmar, pasan }: Abierto) => {
    mundo.confirmar = SE_CORTA;
    mundo.leer = NO_CONTESTA;
    void confirmar();
    await pasan(0);
  };
  const vuelveLaSenal = async (abierto: Abierto) => {
    const { leer } = abierto.mundo;
    await sinRespuesta(abierto);
    abierto.mundo.leer = leer;
    await abierto.pasan(4);
  };
  for (const [caso, pasos, avisos] of [
    ["no contestó nada", async ({ chat }: Abierto) => { await chat().refresh(); }, 0],
    ["se cortó la respuesta", sinRespuesta, 0],
    ["se cortó, y salió mientras se volvía a leer", saleEnMedio, 0],
    ["quedó guardada y se cortó la lectura", sinLectura, 0],
    ["se cortó la respuesta y luego volvió la señal", vuelveLaSenal, 1],
  ] as const) {
    const abierto = await abrirChat();
    await pasos(abierto);
    abierto.salir();
    assert.equal(abierto.mundo.avisos, avisos, caso);
    mock.timers.reset();
  }
});

test("proponer una venta o cambiar de producto también cuenta: la pantalla a la que se sale se pide si se sabe que llegó", async () => {
  for (const [caso, llego, avisos] of [["contestaron", true, 1], ["se cortó", false, 0]] as const) {
    const abierto = await abrirChat();
    abierto.chat().anotarCambio(llego);
    assert.equal(abierto.mundo.avisos, 0, `${caso}: con el chat abierto no se pide nada`);
    abierto.salir();
    assert.equal(abierto.mundo.avisos, avisos, caso);
    mock.timers.reset();
  }
  // Salió antes de que contestaran, y luego contestaron.
  const { mundo, chat, salir } = await abrirChat();
  const { anotarCambio } = chat();
  salir();
  assert.equal(mundo.avisos, 0);
  anotarCambio(true);
  assert.equal(mundo.avisos, 1);
});

test("aceptar una solicitud sin precio manda el que se le puso", async () => {
  const id = "00000000-0000-4000-8000-000000000003";
  const solicitud = venta({ id, intentMessageId: id, saleId: null, status: "requested", price: null, canRespond: true, canConfirm: false });
  const { mundo, chat } = await abrirChat({ items: [solicitud] });
  const propuesta = { price: 80, quantity: 2, notes: "Con caja" };
  await chat().mutate(solicitud, "accept", propuesta);
  assert.deepEqual(mundo.respuestas, [{ accion: "accept", solicitud: id, venta: null, propuesta }]);
});

test("cargar más ventas no quita el aviso de que no se pudieron comprobar: se va cuando se comprueban", async () => {
  const otra = venta({ id: "00000000-0000-4000-8000-000000000002", saleId: "00000000-0000-4000-8000-000000000002", createdAt: "2026-12-20T15:00:00.000Z" });
  const { mundo, tarjeta, pasan, chat } = await abrirChat({ nextCursor: { createdAt: "2026-12-22T15:00:00.000Z", id: VENTA } });
  const conSenal = mundo.leer;
  // Con las demás al día, el aviso es de la página que no cargó, y se quita al cargarla.
  mundo.leer = SE_CORTA;
  await chat().loadMore();
  assert.deepEqual([chat().error, tarjeta().lista], ["No se pudo cargar la siguiente página.", true]);
  mundo.leer = async () => ({ items: [], nextCursor: { createdAt: "2026-12-21T15:00:00.000Z", id: VENTA } });
  await chat().loadMore();
  assert.equal(chat().error, null);

  mundo.leer = SE_CORTA;
  await chat().refresh();
  assert.equal(chat().error, SIN_COMPROBAR);
  mundo.leer = (_ids, cursor) => (cursor ? Promise.resolve({ items: [otra], nextCursor: null }) : SE_CORTA());
  await chat().loadMore();
  assert.equal(chat().history.length, 2, "la página que sigue sí llegó");
  assert.deepEqual([chat().error, tarjeta().lista], [SIN_COMPROBAR, false], "la de antes sigue sin comprobarse");
  await pasan(0);
  assert.deepEqual([chat().error, tarjeta().lista], [SIN_COMPROBAR, false]);
  mundo.leer = conSenal;
  await pasan(30);
  assert.deepEqual([chat().error, tarjeta().lista], [null, true]);
});

/** Un bloqueo o una cuenta oculta: el chat ya no se lee, y viene aparte su última venta. */
const cerrado = (porCancelar: ChatOperation | null) => async (): Promise<Pagina> => ({ items: [], nextCursor: null, error: CHAT_CERRADO, sinAcceso: true, porCancelar });
const SOLO_CANCELAR = venta({ canConfirm: false });
const CANCELADA = venta({ status: "cancelled", canConfirm: false, canReject: false, cancelledAt: "2026-12-22T16:00:00.000Z" });

test("con el chat cerrado queda a la mano la venta por confirmar; al cancelarla se ve en qué acabó", async () => {
  const { mundo, ventana, pasan, chat } = await abrirChat();
  mundo.leer = cerrado(SOLO_CANCELAR);
  await chat().refresh();
  const visto = () => { const { chatCerrado, ready, porCancelar, history } = chat(); return { chatCerrado, ready, porCancelar, primera: history[0], ventas: history.length }; };
  assert.deepEqual(visto(), { chatCerrado: true, ready: false, porCancelar: SOLO_CANCELAR, primera: SOLO_CANCELAR, ventas: 1 });

  mundo.leer = cerrado(CANCELADA);
  assert.equal(await chat().mutate(SOLO_CANCELAR, "reject"), true);
  assert.deepEqual(mundo.respuestas, [{ accion: "reject", solicitud: null, venta: VENTA }]);
  assert.deepEqual(visto(), { chatCerrado: true, ready: false, porCancelar: CANCELADA, primera: CANCELADA, ventas: 1 });
  assert.equal(chat().errorFor(CANCELADA), undefined);
  const lecturas = mundo.lecturas;
  await pasan(600);
  assert.equal(mundo.lecturas, lecturas, "preguntar otra vez da lo mismo");
  // Al volver a la pantalla sí pregunta, y la que canceló no desaparece.
  ventana.dispatchEvent(new Event("focus"));
  await pasan(0);
  assert.equal(mundo.lecturas, lecturas + 1);
  assert.deepEqual(visto(), { chatCerrado: true, ready: false, porCancelar: CANCELADA, primera: CANCELADA, ventas: 1 });

  // Se quitó el bloqueo.
  mundo.leer = async () => ({ items: [CANCELADA], nextCursor: null });
  ventana.dispatchEvent(new Event("focus"));
  await pasan(0);
  assert.deepEqual(visto(), { chatCerrado: false, ready: true, porCancelar: null, primera: CANCELADA, ventas: 1 });
});

test("con el chat cerrado, un corte al cancelar se dice igual que siempre, y se puede repetir al volver la señal", async () => {
  const { mundo, pasan, chat } = await abrirChat();
  mundo.leer = cerrado(SOLO_CANCELAR);
  await chat().refresh();
  mundo.leer = SE_CORTA;
  mundo.confirmar = SE_CORTA;
  await chat().mutate(SOLO_CANCELAR, "reject");
  assert.deepEqual([chat().chatCerrado, chat().porCancelar, chat().errorFor(SOLO_CANCELAR)], [false, SOLO_CANCELAR, NO_SE_SABE]);
  mundo.leer = cerrado(SOLO_CANCELAR);
  await pasan(4);
  assert.deepEqual([chat().chatCerrado, chat().errorFor(SOLO_CANCELAR)], [true, "Tu respuesta no aparece guardada. Puedes repetirla: no se duplica."]);
});

test("con el chat cerrado, la lectura que ya venía en camino tampoco cuenta como comprobada", async () => {
  const { mundo, pasan, chat } = await abrirChat();
  const cierre = cerrado(SOLO_CANCELAR);
  mundo.leer = cierre;
  await chat().refresh();
  mundo.lecturas = 0;
  let contestar = () => {};
  const enCamino = new Promise<void>((listo) => { contestar = listo; });
  mundo.leer = () => (mundo.lecturas > 1 ? SE_CORTA() : enCamino.then(cierre));
  mundo.confirmar = SE_CORTA;
  void chat().refresh();
  await pasan(0);
  const intento = chat().mutate(SOLO_CANCELAR, "reject");
  await pasan(0);
  contestar();
  await intento;
  assert.deepEqual([mundo.lecturas, chat().errorFor(SOLO_CANCELAR)], [2, NO_SE_SABE]);
});

test("con el chat cerrado, si la venta terminó antes de poder cancelarla, dice por qué no se pudo", async () => {
  const completada = venta({ status: "completed", buyerConfirmed: true, canConfirm: false, canReject: false });
  const error = "Esta confirmación ya no está pendiente. Actualiza el chat.";
  for (const antes of ["ya estaba cerrado", "se cerró en ese momento"]) {
    const { mundo, chat } = await abrirChat();
    if (antes === "ya estaba cerrado") {
      mundo.leer = cerrado(SOLO_CANCELAR);
      await chat().refresh();
    }
    mundo.leer = cerrado(completada);
    mundo.confirmar = async () => ({ error, code: "CONFIRMATION_CLOSED" });
    await chat().mutate(chat().porCancelar ?? venta(), "reject");
    assert.deepEqual([chat().porCancelar, chat().errorFor(completada)], [completada, error], antes);
    mock.timers.reset();
  }
});

test("si el chat se cierra justo al cargar más ventas, queda a la mano la que se puede cancelar", async () => {
  const { mundo, pasan, chat } = await abrirChat({ nextCursor: { createdAt: "2026-12-22T15:00:00.000Z", id: VENTA } });
  mundo.leer = cerrado(SOLO_CANCELAR);
  await chat().loadMore();
  await pasan(0);
  const { chatCerrado, ready, porCancelar } = chat();
  assert.deepEqual([chatCerrado, ready, porCancelar], [true, false, SOLO_CANCELAR]);
});

test("al perder el permiso se olvida la venta que quedaba por cancelar", async () => {
  const { mundo, pasan, chat } = await abrirChat();
  mundo.leer = cerrado(SOLO_CANCELAR);
  await chat().refresh();
  assert.equal(chat().porCancelar, SOLO_CANCELAR);
  mundo.permitido = false;
  chat();
  await pasan(0);
  mundo.leer = NO_CONTESTA;
  mundo.permitido = true;
  chat();
  await pasan(0);
  assert.equal(chat().porCancelar, null, "hasta que se vuelva a leer");
});

test("con el chat cerrado y nada por confirmar, no se enseña una venta que ya había terminado", async () => {
  const { mundo, chat } = await abrirChat({ items: [] });
  mundo.leer = cerrado(venta({ status: "completed", canConfirm: false, canReject: false }));
  await chat().refresh();
  assert.deepEqual([chat().chatCerrado, chat().porCancelar, chat().history], [true, null, []]);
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
    ["ya no puede leer el chat", CHAT_CERRADO, /^$/],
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
