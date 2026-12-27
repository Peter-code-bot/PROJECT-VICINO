/**
 * El chat abierto cuando se corta algo que se mandó desde él: no se queda con lo que creía. Vuelve a leer qué producto es
 * y qué ventas hay, y mientras no lo sepa no lo da por hecho.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../pruebas/cargar-real";
import { conEfectos, pintorDeCliente, textoDe } from "../pruebas/pintar-cliente";
import { refrescoCoalescido } from "../realtime/canales-gestionados";
import type { ChatOperation } from "./operations";

type Chat = typeof import("../../app/(marketplace)/chat/[id]/chat-window");
type PropsDelChat = Parameters<Chat["ChatWindow"]>[0];
type Producto = NonNullable<PropsDelChat["product"]>;
type PropsDelFormulario = Parameters<(typeof import("../../app/(marketplace)/chat/[id]/sale-confirmation-form"))["SaleConfirmationForm"]>[0];
type PropsDelSelector = Parameters<(typeof import("../../app/(marketplace)/chat/[id]/chat-product-selector"))["ChatProductSelector"]>[0];

const [COMPRA, VENDE, CHAT] = ["compra", "vende", "chat"];
const nada = () => {};
const producto = (id: string, titulo: string): Producto => ({
  id, titulo, precio: 180, modo_precio: "precio", precio_negociable: true, imagen_principal: null,
  creador_id: VENDE, estatus: "disponible", is_hidden: false,
});
const TAZA = producto("taza", "Taza");
const PLATO = producto("plato", "Plato");
const venta = (status: ChatOperation["status"], product: Producto): ChatOperation => ({
  id: "v1", intentMessageId: null, saleId: "v1", status, source: "manual", productId: product.id, title: product.titulo, kind: "product",
  price: 180, quantity: 1, notes: null, buyerId: COMPRA, sellerId: VENDE, initiatedBy: VENDE, buyerConfirmed: false, sellerConfirmed: true,
  createdAt: "2026-12-20T15:00:00.000Z", completedAt: null, cancelledAt: null, cancelReason: null,
  product: { id: product.id, titulo: product.titulo, slug: product.id, categoria: "hogar" }, canRespond: false, canConfirm: false, canReject: false,
});

/** La pantalla real del chat, con la taza en su revisión 4 y ya leída. */
async function abrirChat({ operaciones = [], elegir }: { operaciones?: ChatOperation[]; elegir?: () => Promise<object> } = {}) {
  const [Formulario, Selector, Historial] = [() => null, () => null, () => null];
  const mundo = {
    /** Lo que tiene guardado el servidor. */
    activo: { product: TAZA, revision: 4 },
    operaciones,
    /** Cómo van las ventas del chat. Sin poder leerlas no se enseña el formulario. */
    ventas: "ready" as "ready" | "error",
    /** Lo que se espera cada lectura del chat antes de contestar. */
    leer: async (): Promise<void> => {},
    lecturas: 0,
    lecturasDeVentas: 0,
    /** Lo que se apuntó para la pantalla a la que se salga: si se sabe que llegó. */
    cambios: [] as boolean[],
    olvidadas: [] as unknown[][],
  };
  const lista = { sigue: () => true, seguir: nada, seguirSiNoLee: nada, quedarse: nada };
  const router = { refresh: nada };
  const canal = { on: () => canal, subscribe: () => canal };
  const cliente = { channel: () => canal };
  const conOyentes = { addEventListener: nada, removeEventListener: nada };
  const pintor = pintorDeCliente();
  const { react, correr } = conEfectos(pintor.react);
  const { ChatWindow } = await cargarReal<Chat>("app/(marketplace)/chat/[id]/chat-window.tsx", {
    globales: { window: conOyentes, document: { ...conOyentes, visibilityState: "visible" }, navigator: { onLine: true } },
    stubs: {
      react: { ...react, useMemo: (crear: () => unknown) => crear(), useLayoutEffect: nada },
      "next/navigation": { useRouter: () => router },
      "./chat-sales-history-drawer": { ChatSalesHistoryDrawer: Historial },
      "./sale-confirmation-form": { SaleConfirmationForm: Formulario, olvidarVentasEnDuda: (...de: unknown[]) => { mundo.olvidadas.push(de); } },
      "./chat-product-selector": { ChatProductSelector: Selector },
      "@/lib/chat/producto-del-chat": { elegirProducto: () => { assert.ok(elegir, "no hacía falta cambiar el producto"); return elegir(); } },
      "@/hooks/use-respuestas-rapidas": { useRespuestasRapidas: () => ({ sugeridas: [], indice: 0 }) },
      "@/hooks/use-seguir-lo-ultimo": { useSeguirLoUltimo: () => lista },
      "@/hooks/use-infinite-cursor": { useInfiniteCursor: () => ({ items: [], appendLive: nada, removeItem: nada, setItems: nada, loadMore: nada }) },
      "@/hooks/use-deferred-sales": { useDeferredSales: () => ({ sales: [], status: mundo.ventas, updateLive: nada, applySnapshot: nada, failed: nada }) },
      "@/hooks/use-chat-operations": {
        useChatOperations: () => ({
          operations: mundo.operaciones, history: mundo.operaciones, ready: true, nextCursor: null, error: null, isPending: () => false, errorFor: nada,
          refresh: () => { mundo.lecturasDeVentas += 1; }, anotarCambio: (llego: boolean) => { mundo.cambios.push(llego); },
        }),
      },
      "@/hooks/use-pagos-de-operaciones": { usePagosDeOperaciones: () => ({ porVenta: new Map(), refrescar: nada }) },
      "@/lib/pagos/flag": { pagosHabilitado: () => false },
      "@/lib/supabase/client": { createClient: () => cliente },
      "@/lib/chat/attachments": { CHAT_BUCKET: "chat", leerAdjuntos: nada, subirAdjuntos: nada },
      "@/lib/realtime/canales-gestionados": { canalesGestionados: () => ({ registrar: () => nada, reintentar: nada }), refrescoCoalescido },
      "@/lib/realtime/recuperacion-conexion": {
        recuperacionConexion: () => ({ esperando: nada, estado: nada, pausar: nada, reintentar: nada, confirmada: nada, falloConsulta: nada, cancelar: nada }),
      },
      "@/lib/net/reintento-solo": { reintentoSolo: () => ({ fallo: nada, exito: nada, parar: nada }) },
      "@/lib/realtime/reconciliar-chat": {
        reconciliarChat: async () => {
          mundo.lecturas += 1;
          const activeProduct = { ...mundo.activo };
          await mundo.leer();
          return { denied: false, messages: [], cursor: null, intervalo: null, deletedAt: null, activeProduct };
        },
        recuperarVentasChat: () => new Promise(nada), fusionarMensajes: (previos: unknown) => previos, ultimoConfirmado: () => null,
      },
    },
    aislarEntrada: {
      reales: ["@/lib/chat/operations", "@/lib/chat/producto-activo", "@/lib/chat/venta-vencida", "@/lib/pagos/oferta", "@/lib/perfil/confianza", "@/lib/utils"],
    },
  });
  const props: PropsDelChat = {
    chatId: CHAT, currentUserId: COMPRA, isBuyer: true, otherUser: { id: VENDE, nombre: "Barro Vivo", foto: null, trust_level: "nuevo" },
    product: TAZA, productRevision: 4, initialMessages: [], initialSaleConfirmations: [], deletedAt: null,
  };
  const pantalla = pintor.montar(ChatWindow, props);
  const calma = async () => {
    for (let n = 0; n < 4; n++) { pantalla.arbol(); correr(); await new Promise((listo) => setImmediate(listo)); }
  };
  const propsDe = (tipo: unknown) => buscarElementos(pantalla.arbol(), tipo)[0]?.props;
  await calma();
  Object.assign(mundo, { lecturas: 0, lecturasDeVentas: 0 });
  return {
    mundo, calma,
    formulario: () => propsDe(Formulario) as unknown as PropsDelFormulario | undefined,
    selector: () => propsDe(Selector) as unknown as PropsDelSelector | undefined,
    texto: () => textoDe(pantalla.arbol()),
    lasVentas: async (ventas: "ready" | "error") => { mundo.ventas = ventas; await calma(); },
    tocar: async (nombre: string) => { await pantalla.tocar(nombre); await calma(); },
    /** «Confirmar venta», en la cabecera. */
    confirmarVenta: () => (buscarPorProp(pantalla.arbol(), "className", "boton-venta-vidrio shrink-0")[0]?.onClick as (e: object) => void)({ currentTarget: null }),
    /** «Volver a pedir confirmación» de esa venta, en el historial. */
    volverAPedir: async (op: ChatOperation) => {
      const volver = (propsDe(Historial)?.alVolverAPedir as (op: ChatOperation) => undefined | (() => Promise<string | null>))(op);
      assert.ok(volver, "no se ofrece volver a pedirla");
      const motivo = await volver();
      await calma();
      return motivo;
    },
  };
}

test("al proponer una venta, haya contestado o no, se vuelven a leer el chat y sus ventas", async () => {
  for (const [llama, llego] of [["onCreated", true], ["onSinRespuesta", false]] as const) {
    const chat = await abrirChat();
    chat.confirmarVenta();
    const formulario = chat.formulario();
    assert.ok(formulario, "no se abrió");
    formulario[llama]?.();
    await chat.calma();
    assert.deepEqual([chat.mundo.cambios, chat.mundo.lecturas, chat.mundo.lecturasDeVentas], [[llego], 1, 1], llama);
  }
});

test("cuando se ve una venta por confirmar, el formulario y lo que quedó en duda en este chat se enteran, y de si es la suya", async () => {
  for (const [caso, cual, esOtra] of [
    ["la que mandó", { initiatedBy: COMPRA }, false],
    ["la que propuso la otra persona", { initiatedBy: VENDE }, true],
    ["una solicitud que aceptó en su tarjeta", { initiatedBy: COMPRA, status: "accepted", source: "purchase" }, true],
  ] as Array<[string, Partial<ChatOperation>, boolean]>) {
    const chat = await abrirChat();
    chat.confirmarVenta();
    await chat.calma();
    assert.deepEqual([chat.formulario()?.hayVentaPorConfirmar, chat.formulario()?.esOtraVenta, chat.mundo.olvidadas], [false, false, []], caso);
    chat.mundo.operaciones = [{ ...venta("pending_confirmation", TAZA), ...cual }];
    await chat.calma();
    assert.deepEqual([chat.formulario()?.hayVentaPorConfirmar, chat.formulario()?.esOtraVenta, chat.mundo.olvidadas], [true, esOtra, [[COMPRA, CHAT, esOtra]]], caso);
  }
});

test("una venta que se cierra mientras su formulario no se ve ya no vuelve a salir", async () => {
  const chat = await abrirChat();
  chat.confirmarVenta();
  const cerrar = chat.formulario()?.onClose;
  assert.ok(cerrar, "no se abrió");
  // Las ventas no se pudieron leer: el formulario se quita sin que nadie lo cierre, y luego vuelve.
  await chat.lasVentas("error");
  assert.equal(chat.formulario(), undefined);
  await chat.lasVentas("ready");
  assert.equal(chat.formulario()?.product?.id, TAZA.id);
  await chat.lasVentas("error");
  cerrar();
  await chat.lasVentas("ready");
  assert.equal(chat.formulario(), undefined);
});

test("una venta que se cierra cuando el chat ya tiene otro producto quita su aviso, y no cierra la que se abrió después", async () => {
  const AVISO = "El producto cambió o dejó de estar disponible.";
  const chat = await abrirChat();
  chat.confirmarVenta();
  const cerrar = chat.formulario()?.onClose;
  await chat.tocar("Cambiar producto");
  chat.mundo.activo = { product: PLATO, revision: 5 };
  chat.selector()?.onSelected(chat.mundo.activo);
  await chat.calma();
  assert.deepEqual([chat.formulario(), chat.texto().includes(AVISO)], [undefined, true]);
  cerrar?.();
  assert.equal(chat.texto().includes(AVISO), false);
  chat.confirmarVenta();
  cerrar?.();
  assert.equal(chat.formulario()?.product?.id, PLATO.id);
});

test("si se corta al cambiar de producto se lee cuál quedó, y se enseña ese", async () => {
  for (const quedo of [{ product: TAZA, revision: 4 }, { product: PLATO, revision: 5 }]) {
    const chat = await abrirChat();
    await chat.tocar("Cambiar producto");
    chat.mundo.activo = quedo;
    assert.equal(chat.selector()?.onSinRespuesta?.(4), true, "sigue a la vista el de antes");
    assert.equal(chat.selector()?.revisando, true, "todavía no se sabe");
    await chat.calma();
    assert.deepEqual([chat.selector()?.active, chat.selector()?.revisando], [quedo, false]);
    assert.deepEqual([chat.mundo.cambios, chat.mundo.lecturas], [[false], 1]);
    assert.ok(chat.texto().includes(quedo.product.titulo), "la barra enseña el que quedó");
  }
});

test("si el chat ya enseña otro producto cuando se corta el cambio, no hay duda de cuál quedó", async () => {
  const chat = await abrirChat();
  await chat.tocar("Cambiar producto");
  const seCorta = chat.selector()?.onSinRespuesta;
  // El cambio se vio en el chat antes de que contestaran.
  chat.mundo.activo = { product: PLATO, revision: 5 };
  chat.selector()?.onSelected(chat.mundo.activo);
  await chat.calma();
  assert.equal(seCorta?.(4), false);
});

test("una lectura que ya iba en camino no dice en qué quedó un cambio que se cortó después", async () => {
  const chat = await abrirChat();
  await chat.tocar("Cambiar producto");
  const lecturas: Array<() => void> = [];
  chat.mundo.leer = () => new Promise((listo) => { lecturas.push(listo); });
  const terminaUna = async () => { lecturas.shift()?.(); await chat.calma(); };
  chat.selector()?.onSinRespuesta?.(4);
  await chat.calma();
  // Lo aplica otra vez, y se vuelve a cortar antes de que termine esa lectura.
  chat.selector()?.onSinRespuesta?.(4);
  await terminaUna();
  assert.deepEqual([chat.selector()?.revisando, chat.mundo.lecturas], [true, 2]);
  await terminaUna();
  assert.deepEqual([chat.selector()?.revisando, lecturas.length], [false, 0]);
});

test("un cambio de producto que contesta con el selector ya cerrado se aplica, y no cierra lo que se abrió después", async () => {
  const chat = await abrirChat();
  await chat.tocar("Cambiar producto");
  const alElegir = chat.selector()?.onSelected;
  assert.ok(alElegir);
  await chat.tocar("Cerrar selección");
  assert.equal(chat.selector(), undefined);
  await chat.tocar("Cambiar producto");
  chat.mundo.activo = { product: PLATO, revision: 5 };
  alElegir(chat.mundo.activo);
  await chat.calma();
  assert.deepEqual(chat.selector()?.active, chat.mundo.activo);
  assert.deepEqual([chat.mundo.cambios, chat.mundo.lecturas], [[true], 1]);
  chat.selector()?.onClose?.();
  assert.equal(chat.selector(), undefined);
});

test("si contesta cuando ya se estaba llenando la venta del producto de antes, esa se quita y se dice por qué", async () => {
  const chat = await abrirChat();
  await chat.tocar("Cambiar producto");
  const alElegir = chat.selector()?.onSelected;
  assert.ok(alElegir);
  await chat.tocar("Cerrar selección");
  chat.confirmarVenta();
  assert.equal(chat.formulario()?.product?.id, TAZA.id);
  // Cuál es ya lo dice esa respuesta: no espera a volver a leer el chat.
  chat.mundo.leer = () => new Promise(nada);
  alElegir({ product: PLATO, revision: 5 });
  await chat.calma();
  assert.equal(chat.formulario(), undefined);
  assert.ok(chat.texto().includes("El producto cambió o dejó de estar disponible."));
});

test("si volver a pedir una venta se corta al cambiar el producto, no abre nada y se vuelve a leer el chat", async () => {
  const vencida = venta("expired", PLATO);
  for (const [caso, elegir] of [
    ["sin red", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["no se supo", async () => ({ error: "No se pudo comprobar el resultado. Reintenta el mismo envío.", code: "UNAVAILABLE" })],
  ] as Array<[string, () => Promise<object>]>) {
    const chat = await abrirChat({ operaciones: [vencida], elegir });
    assert.match(String(await chat.volverAPedir(vencida)), /^No pudimos abrir la confirmación\. /, caso);
    assert.deepEqual([chat.formulario(), chat.mundo.cambios, chat.mundo.lecturas], [undefined, [false], 1], caso);
  }
  const chat = await abrirChat({ operaciones: [vencida], elegir: async () => ({ data: { product: PLATO, revision: 5 } }) });
  assert.equal(await chat.volverAPedir(vencida), null);
  assert.deepEqual([chat.formulario()?.product?.id, chat.mundo.cambios], [PLATO.id, [true]]);
});
