/**
 * Una venta que venció sin confirmarse, en los archivos reales del chat: los avisos que escribe la base salen
 * centrados, y desde ahí o desde la tarjeta se abre el formulario de siempre con los datos puestos. No se manda nada
 * hasta que la persona lo envía.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../pruebas/pintar-cliente";
import { MENSAJE_OTRA_VERSION } from "../sin-lanzar";
import { CHAT_CERRADO, type ChatOperation } from "./operations";
import { sePuedeVolverAPedir, type VentaAnterior } from "./venta-vencida";

type Chat = typeof import("../../app/(marketplace)/chat/[id]/chat-window");
type Tarjeta = typeof import("../../app/(marketplace)/chat/[id]/chat-operation-card");
type Historial = typeof import("../../app/(marketplace)/chat/[id]/chat-sales-history-drawer");
type Vencida = typeof import("../../app/(marketplace)/chat/[id]/venta-vencida");
type Formulario = typeof import("../../app/(marketplace)/chat/[id]/sale-confirmation-form");
type PropsDelChat = Parameters<Chat["ChatWindow"]>[0];
type Mensaje = PropsDelChat["initialMessages"][number];
type Producto = NonNullable<PropsDelChat["product"]>;
type Pedir = () => Promise<string | null>;

const COMPRA = "00000000-0000-4000-8000-00000000000a";
const VENDE = "00000000-0000-4000-8000-00000000000b";
const CHAT = "00000000-0000-4000-8000-00000000000c";
const VENTA = "00000000-0000-4000-8000-00000000000d";
const OTRA_VENTA = "00000000-0000-4000-8000-00000000000e";
const BOTON = "Volver a pedir confirmación";
const nada = () => {};
const asentar = async () => {
  for (let n = 0; n < 5; n++) await new Promise((listo) => setImmediate(listo));
};

const producto = (extra: Partial<Producto> = {}): Producto => ({
  id: "taza", titulo: "Taza", precio: 180, modo_precio: "precio", precio_negociable: true, imagen_principal: null,
  creador_id: VENDE, estatus: "disponible", is_hidden: false, ...extra,
});
const TAZA = producto();
const PLATO = producto({ id: "plato", titulo: "Plato" });

/** Dos tazas por 300 pesos que nadie confirmó a tiempo. */
const venta = (extra: Partial<ChatOperation> = {}): ChatOperation => ({
  id: VENTA, intentMessageId: null, saleId: VENTA, status: "expired", source: "manual",
  productId: TAZA.id, title: "Taza", kind: "product", price: 300, quantity: 2, notes: "Con caja",
  buyerId: COMPRA, sellerId: VENDE, initiatedBy: VENDE, buyerConfirmed: false, sellerConfirmed: true,
  createdAt: "2026-12-20T15:00:00.000Z", completedAt: null, cancelledAt: null, cancelReason: null,
  product: { id: TAZA.id, titulo: "Taza", slug: "taza", categoria: "hogar" },
  canRespond: false, canConfirm: false, canReject: false, ...extra,
});
const otraVenta = (extra: Partial<ChatOperation>) => venta({ id: OTRA_VENTA, saleId: OTRA_VENTA, ...extra });
const ANTERIOR: VentaAnterior = { id: VENTA, total: 300, cantidad: 2, notas: "Con caja" };

const iguales = (a?: unknown[], b?: unknown[]) => !!a && !!b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

/** Los hooks justos para pintar una pantalla varias veces: guardan su estado y, como en React, un efecto solo vuelve a
 * correr si cambió algo de lo que mira. */
function hooks() {
  let memoria: unknown[] = [];
  let turno = 0;
  let efectos: Array<() => unknown> = [];
  const valorDe = (v: unknown, previo?: unknown) => (typeof v === "function" ? v(previo) : v);
  const casilla = (crear: () => unknown) => {
    const n = turno++;
    if (!(n in memoria)) memoria[n] = crear();
    return n;
  };
  const segun = (deps: unknown[] | undefined, crear: () => unknown) => {
    const n = turno++;
    const previo = memoria[n] as { deps?: unknown[]; valor: unknown } | undefined;
    if (!previo || !iguales(previo.deps, deps)) memoria[n] = { deps, valor: crear() };
    return (memoria[n] as { valor: unknown }).valor;
  };
  const react = {
    useState: (inicial: unknown) => {
      const n = casilla(() => valorDe(inicial));
      return [memoria[n], (v: unknown) => { memoria[n] = valorDe(v, memoria[n]); }];
    },
    useRef: (inicial: unknown) => memoria[casilla(() => ({ current: inicial }))],
    useMemo: (crear: () => unknown, deps?: unknown[]) => segun(deps, crear),
    useCallback: (fn: unknown, deps?: unknown[]) => segun(deps, () => fn),
    useEffect: (efecto: () => unknown, deps?: unknown[]) => void segun(deps, () => efectos.push(efecto)),
    useLayoutEffect: nada,
    useTransition: () => [false, (fn: () => unknown) => void fn()],
  };
  return {
    react,
    pintar: <T>(componente: () => T): T => { turno = 0; return componente(); },
    correrEfectos: () => {
      const porCorrer = efectos;
      efectos = [];
      for (const efecto of porCorrer) efecto();
    },
    /** Como al cerrarlo y volverlo a abrir: sin lo que recordaba. */
    desmontar: () => { memoria = []; efectos = []; },
  };
}

test("se puede volver a pedir una venta vencida, y ninguna otra", () => {
  assert.equal(sePuedeVolverAPedir(venta(), [venta()]), true);
  for (const status of ["requested", "accepted", "pending_confirmation", "completed", "rejected", "cancelled", "legacy"] as const) {
    assert.equal(sePuedeVolverAPedir(venta({ status }), [venta({ status })]), false, status);
  }
});

test("no se vuelve a pedir sin publicación, con otra venta por confirmar en el chat, ni si de esa publicación ya hay algo posterior", () => {
  const antes = "2026-12-19T15:00:00.000Z";
  const despues = "2026-12-21T15:00:00.000Z";
  const junto = (otra: Partial<ChatOperation>) => sePuedeVolverAPedir(venta(), [otraVenta(otra), venta()]);
  assert.equal(sePuedeVolverAPedir(venta({ product: null }), []), false, "la publicación ya no se ve");
  assert.equal(sePuedeVolverAPedir(venta({ productId: null, product: null }), []), false);
  // La base deja una sola venta por confirmar en cada chat, sea de lo que sea.
  for (const status of ["accepted", "pending_confirmation"] as const) {
    assert.equal(junto({ status, productId: PLATO.id, createdAt: antes }), false, status);
  }
  for (const status of ["requested", "completed", "rejected", "expired"] as const) {
    assert.equal(junto({ status, createdAt: despues }), false, `${status}, después`);
    assert.equal(junto({ status, createdAt: antes }), true, `${status}, antes`);
    assert.equal(junto({ status, createdAt: despues, productId: PLATO.id }), true, `${status}, de otra publicación`);
  }
});

const montarBoton = async (alPedir: Pedir, disabled?: boolean) => {
  const pintor = pintorDeCliente();
  const { BotonVolverAPedir } = await cargarReal<Vencida>("app/(marketplace)/chat/[id]/venta-vencida.tsx", { stubs: { react: pintor.react } });
  return pintor.montar(BotonVolverAPedir, { alPedir, disabled });
};

test("el botón dice por qué no se pudo abrir y deja reintentar", async () => {
  const motivos = ["El producto del chat cambió.", null];
  let toques = 0;
  const pantalla = await montarBoton(async () => { toques++; return motivos.shift() ?? null; });
  const motivo = () => textoDe(buscarPorProp(pantalla.arbol(), "role", "alert").map((p) => p.children));
  assert.equal(motivo(), "");
  await pantalla.tocar(BOTON);
  await asentar();
  assert.equal(motivo(), "El producto del chat cambió.");
  await pantalla.tocar(BOTON);
  await asentar();
  assert.deepEqual([motivo(), toques], ["", 2]);
});

test("con doble toque se abre una sola vez, y mientras tanto el botón se apaga", async () => {
  let toques = 0;
  let abrir: (motivo?: string) => void = nada;
  const pantalla = await montarBoton(() => { toques++; return new Promise((listo) => { abrir = (motivo) => listo(motivo ?? null); }); });
  // Los dos toques le llegan al mismo botón, antes de que se repinte.
  const alTocar = buscarElementos(pantalla.arbol(), "button")[0]?.props?.onClick as () => void;
  alTocar();
  alTocar();
  assert.equal(toques, 1);
  const apagado = () => buscarElementos(pantalla.arbol(), "button")[0]?.props?.disabled;
  assert.equal(apagado(), true);
  abrir("No se pudo.");
  await asentar();
  assert.equal(apagado(), false);
  const motivos = () => buscarPorProp(pantalla.arbol(), "role", "alert").length;
  assert.equal(motivos(), 1);
  await pantalla.tocar(BOTON);
  assert.deepEqual([toques, motivos()], [2, 0], "al reintentar, el motivo de antes se quita");
  abrir();
  await asentar();
  assert.equal(buscarElementos((await montarBoton(async () => null, true)).arbol(), "button")[0]?.props?.disabled, true);
});

test("si VICINO se actualizó, el botón ofrece actualizar", async () => {
  const pantalla = await montarBoton(async () => MENSAJE_OTRA_VERSION);
  await pantalla.tocar(BOTON);
  await asentar();
  assert.equal(buscarPorProp(pantalla.arbol(), "mensaje", MENSAJE_OTRA_VERSION).length, 1);
});

test("la tarjeta de la venta vencida lleva el botón cuando el chat la puede volver a pedir", async () => {
  const { ChatOperationCard } = await cargarReal<Tarjeta>("app/(marketplace)/chat/[id]/chat-operation-card.tsx");
  const pintar = (mas: Partial<Parameters<Tarjeta["ChatOperationCard"]>[0]>) => renderToStaticMarkup(createElement(ChatOperationCard, {
    operation: venta(), currentUserId: COMPRA, expanded: false, onToggle: nada, busy: false, onAction: async () => true, ...mas,
  }));
  const conBoton = pintar({ onVolverAPedir: async () => null });
  assert.match(conBoton, /Venta vencida/);
  assert.match(conBoton, new RegExp(`<button[^>]*>(?:(?!</button>).)*${BOTON}</button>`));
  assert.doesNotMatch(pintar({}), new RegExp(BOTON));
  const apagado = pintar({ onVolverAPedir: async () => null, disabled: true });
  assert.match(apagado, new RegExp(`<button[^>]* disabled=""[^>]*>(?:(?!</button>).)*${BOTON}</button>`));
});

test("el historial enseña el botón en las mismas ventas que la conversación", async () => {
  const { ChatSalesHistoryDrawer } = await cargarReal<Historial>("app/(marketplace)/chat/[id]/chat-sales-history-drawer.tsx", {
    stubs: { react: { useState: (crear: () => unknown) => [crear(), nada], useRef: (current: unknown) => ({ current }) } },
    aislarEntrada: { reales: [] },
  });
  const [vencida, cerrada] = [venta(), otraVenta({ status: "completed" })];
  const model = {
    history: [vencida, cerrada], ready: true, error: null, nextCursor: null, loadingMore: false,
    isPending: () => false, errorFor: () => undefined, mutate: async () => true, refresh: async () => true, loadMore: async () => {},
  } as unknown as Parameters<Historial["ChatSalesHistoryDrawer"]>[0]["model"];
  const pedir: Pedir = async () => null;
  const arbol = ChatSalesHistoryDrawer({
    open: true, onClose: nada, currentUserId: COMPRA, model, stateKey: "k", expanded: new Set(), onToggle: nada,
    onBeforeProduct: nada, onRestoreFocus: nada, alVolverAPedir: (op: ChatOperation) => (op === vencida ? pedir : undefined),
  });
  const boton = (op: ChatOperation) => buscarPorProp(arbol, "operation", op)[0]?.onVolverAPedir;
  assert.deepEqual([boton(vencida), boton(cerrada)], [pedir, undefined]);

  // Con el chat cerrado: se puede cancelar la que quedó por confirmar, y nada más.
  const pendiente = otraVenta({ status: "pending_confirmation", canReject: true });
  const cerrado = ChatSalesHistoryDrawer({
    open: true, onClose: nada, currentUserId: COMPRA, stateKey: "k", expanded: new Set(), onToggle: nada, onBeforeProduct: nada,
    onRestoreFocus: nada, ofrecePago: () => true, alVolverAPedir: () => pedir,
    model: { ...model, history: [pendiente, vencida], ready: false, error: CHAT_CERRADO, chatCerrado: true, porCancelar: pendiente },
  });
  const comoSale = (op: ChatOperation) => {
    const tarjeta = buscarPorProp(cerrado, "operation", op)[0];
    return [tarjeta?.sinConversacion, tarjeta?.disabled, tarjeta?.ofrecePago, tarjeta?.onVolverAPedir];
  };
  assert.deepEqual(comoSale(pendiente), [true, false, false, undefined]);
  assert.deepEqual(comoSale(vencida), [false, true, true, pedir]);
  assert.equal(textoDe(buscarPorProp(cerrado, "role", "alert")[0]?.children), CHAT_CERRADO, "sin «Reintentar», que no serviría");
});

test("el aviso enseña el texto que escribió la base y lo que lleve debajo", async () => {
  const { AvisoDeVenta } = await cargarReal<Vencida>("app/(marketplace)/chat/[id]/venta-vencida.tsx");
  const html = renderToStaticMarkup(createElement(AvisoDeVenta, { texto: 'La venta de "Taza" venció.', creadoAt: null }, createElement("b", null, "abajo")));
  assert.match(html, /La venta de &quot;Taza&quot; venció\..*<b>abajo<\/b>/);
  assert.doesNotMatch(html, /<button/);
});

const mensaje = (id: string, message_type: string, texto: string): Mensaje => ({
  id, chat_id: CHAT, autor_id: VENDE, texto, attachments: [], created_at: "2026-12-23T15:00:00+00:00",
  leido_por_comprador: false, leido_por_vendedor: true, message_type, sale_confirmation_id: VENTA,
});
const PROPUESTA = mensaje("propuesta", "sale_proposed", "Propuse una venta.");
const POR_VENCER = mensaje("por-vencer", "venta_por_vencer", 'Falta confirmar la venta de "Taza". Vence el 23/12 a las 9:00 AM.');
const VENCIDA = mensaje("vencida", "venta_vencida", 'La venta de "Taza" venció sin confirmarse.');

interface Escena {
  operaciones?: ChatOperation[];
  producto?: Producto;
  /** Lo que contesta el servidor al cambiar el producto del chat. Sin decirlo, no debería cambiarse. */
  elegir?: () => Promise<object>;
  ventas?: "ready" | "loading" | "error";
  /** Falso mientras se comprueban las operaciones del chat. */
  listas?: boolean;
  conPago?: boolean;
  /** Con los pagos encendidos: si ya se leyó cuáles ventas llevan uno. Sin decirlo, están apagados. */
  pagos?: "sin leer" | "leídos";
  /** Leídos los pagos, si la venta se puede pagar con tarjeta. */
  sePuedePagar?: boolean;
  deOtraCuenta?: boolean;
  /** El chat se cerró, y esta es la venta que todavía se puede cancelar. */
  porCancelar?: ChatOperation;
}

/** La pantalla real del chat, vista por quien compra, con el producto en su revisión 4. */
async function abrirChat({ operaciones = [venta()], producto: activo = TAZA, elegir, ventas = "ready", listas = true, conPago = false, pagos, sePuedePagar = false, deOtraCuenta = false, porCancelar }: Escena = {}) {
  const [EnTarjeta, EnAviso, Boton, ElFormulario, ElHistorial, Selector] = [() => null, () => null, () => null, () => null, () => null, () => null];
  const elegidas: object[] = [];
  /** Lo que hay guardado: es lo que trae una relectura del chat. */
  const servidor = { product: activo, revision: 4 };
  const documento = { addEventListener: nada, removeEventListener: nada, visibilityState: "visible", activeElement: null as { id: string } | null };
  const conOyentes = { addEventListener: nada, removeEventListener: nada };
  let pedidas: string[] = [];
  let lecturasDeVentas = 0;
  const canal = { on: () => canal, subscribe: () => canal };
  const cliente = { channel: () => canal };
  let refrescos = 0;
  const router = { refresh: () => { refrescos++; } };
  let alSalir: () => void = nada;
  let seCerro = false;
  const cuenta = { esOtraCuenta: true, nombre: "Otra", acciones: null, supabase: cliente, leer: nada, pedirCambio: nada };
  const { react, pintar, correrEfectos } = hooks();
  const { ChatWindow } = await cargarReal<Chat>("app/(marketplace)/chat/[id]/chat-window.tsx", {
    globales: { window: conOyentes, document: documento, navigator: { onLine: true } },
    stubs: {
      react,
      "next/navigation": { useRouter: () => router },
      "../actions": {
        sendMessage: () => assert.fail("mandó un mensaje"),
        getMessagesBefore: nada,
      },
      "@/lib/chat/producto-del-chat": {
        elegirProducto: (entrada: object) => {
          assert.ok(elegir, "no hacía falta cambiar el producto del chat");
          elegidas.push(entrada);
          return elegir();
        },
      },
      "./chat-operation-card": { ChatOperationCard: EnTarjeta },
      "./venta-vencida": { AvisoDeVenta: EnAviso, BotonVolverAPedir: Boton },
      "./sale-confirmation-form": { SaleConfirmationForm: ElFormulario, olvidarVentasEnDuda: nada },
      "./chat-sales-history-drawer": { ChatSalesHistoryDrawer: ElHistorial },
      "./chat-product-selector": { ChatProductSelector: Selector },
      "@/components/chat/cuenta-del-chat": { useCuentaDelChat: () => (deOtraCuenta ? cuenta : null) },
      "@/hooks/use-respuestas-rapidas": { useRespuestasRapidas: () => ({ sugeridas: [], indice: 0 }) },
      "@/hooks/use-infinite-cursor": { useInfiniteCursor: () => ({ items: [PROPUESTA, POR_VENCER, VENCIDA], appendLive: nada, setItems: nada, loadMore: nada }) },
      "@/hooks/use-deferred-sales": { useDeferredSales: () => ({ sales: [], status: ventas, updateLive: nada, applySnapshot: nada, failed: nada }) },
      "@/hooks/use-chat-operations": {
        useChatOperations: (_chat: string, ids: string[], _restaurar: unknown, _permitido: boolean, aviso: () => void) => {
          pedidas = ids;
          alSalir = aviso;
          const abierto = { operations: operaciones, history: operaciones, ready: listas, nextCursor: null, error: null, refresh: nada, anotarCambio: nada, isPending: () => false, errorFor: () => undefined };
          const cerrado = (seCerro || porCancelar) && { chatCerrado: true, ready: false, error: CHAT_CERRADO };
          return { ...abierto, ...cerrado, ...(porCancelar && { operations: [], history: [porCancelar], porCancelar }) };
        },
      },
      "@/hooks/use-pagos-de-operaciones": { usePagosDeOperaciones: () => ({ porVenta: new Map(conPago || pagos === "leídos" ? [[VENTA, { orden: conPago ? {} : null, puedeOfrecer: sePuedePagar }]] : []), refrescar: nada }) },
      "@/lib/pagos/flag": { pagosHabilitado: () => !!pagos },
      "@/lib/supabase/client": { createClient: () => cliente },
      "@/lib/chat/attachments": { CHAT_BUCKET: "chat", leerAdjuntos: (adjuntos: unknown) => adjuntos, subirAdjuntos: nada },
      "@/lib/realtime/canales-gestionados": {
        canalesGestionados: () => ({ registrar: () => nada, reintentar: nada }),
        refrescoCoalescido: (leer: () => Promise<void>) => ({ solicitar: () => void leer(), cancelar: nada }),
      },
      "@/lib/realtime/recuperacion-conexion": {
        recuperacionConexion: () => ({ esperando: nada, estado: nada, pausar: nada, reintentar: nada, confirmada: nada, falloConsulta: nada, cancelar: nada }),
      },
      "@/lib/net/reintento-solo": { reintentoSolo: () => ({ fallo: nada, exito: nada, parar: nada }) },
      "@/lib/realtime/reconciliar-chat": {
        reconciliarChat: async () => ({ denied: false, messages: [], cursor: null, intervalo: null, deletedAt: null, activeProduct: { ...servidor } }),
        recuperarVentasChat: async () => { lecturasDeVentas++; return []; }, fusionarMensajes: (previos: unknown) => previos, ultimoConfirmado: () => null,
      },
    },
    aislarEntrada: {
      reales: ["@/lib/auth/con-tope", "@/lib/chat/operations", "@/lib/chat/producto-activo", "@/lib/chat/venta-vencida", "@/lib/pagos/oferta", "@/lib/perfil/confianza", "@/lib/sin-lanzar", "@/lib/utils", "@/hooks/use-seguir-lo-ultimo"],
    },
  });
  const props: PropsDelChat = {
    chatId: CHAT, currentUserId: COMPRA, isBuyer: true, otherUser: { id: VENDE, nombre: "Barro Vivo", foto: null, trust_level: "nuevo" },
    product: activo, productRevision: 4, initialMessages: [], initialSaleConfirmations: [], deletedAt: null,
  };
  const arbol = () => pintar(() => ChatWindow(props));
  arbol();
  correrEfectos();
  await asentar();
  const fila = (m: Mensaje) => buscarPorProp(arbol(), "data-message-id", m.id)[0];
  const propsDe = (tipo: unknown) => buscarElementos(arbol(), tipo)[0]?.props;
  /** «Confirmar venta», en la cabecera. */
  const enLaCabecera = () => buscarPorProp(arbol(), "className", "boton-venta-vidrio shrink-0")[0];
  return {
    fila, elegidas, servidor, documento, Boton, enLaCabecera,
    salir: () => alSalir(),
    refrescos: () => refrescos,
    /** Un bloqueo con el chat ya abierto: lo que se había leído sigue ahí, y ya no se puede tocar. */
    seCierra: () => { seCerro = true; },
    estados: () => buscarPorProp(arbol(), "role", "status").map((p) => textoDe(p.children)),
    tarjetas: (dentroDe: unknown = arbol()) => buscarElementos(dentroDe, EnTarjeta).map((tarjeta) => tarjeta.props),
    alertas: () => buscarPorProp(arbol(), "role", "alert"),
    pedidas: () => pedidas,
    lecturasDeVentas: () => lecturasDeVentas,
    aviso: (m: Mensaje) => buscarElementos(fila(m)?.children, EnAviso)[0]?.props,
    formulario: () => propsDe(ElFormulario) as undefined | { anterior?: VentaAnterior; product: Producto; productRevision: number; onClose: () => void },
    /** Con otra clave, React lo monta de nuevo. */
    claveDelFormulario: () => (buscarElementos(arbol(), ElFormulario)[0] as { key?: string } | undefined)?.key,
    historial: () => propsDe(ElHistorial) as { open: boolean; alVolverAPedir: (op: ChatOperation) => Pedir | undefined; onRestoreFocus: () => void },
    selector: () => propsDe(Selector),
    confirmarVenta: () => (enLaCabecera()?.onClick as (e: object) => void)({ currentTarget: null }),
    boton: (nombre: string) => buscarElementos(arbol(), "button").find((b) => (b.props?.["aria-label"] ?? textoDe(b)) === nombre)?.props?.onClick as (e?: object) => void,
    /** Lo que hace «Volver a pedir confirmación» en cada sitio; undefined donde no sale. */
    volver: {
      "la tarjeta": () => propsDe(EnTarjeta)?.onVolverAPedir as Pedir | undefined,
      "el aviso": () => buscarElementos(fila(VENCIDA)?.children, Boton)[0]?.props?.alPedir as Pedir | undefined,
      "el historial": () => (propsDe(ElHistorial)?.alVolverAPedir as undefined | ((op: ChatOperation) => Pedir | undefined))?.(operaciones[0]!),
    },
  };
}
const SITIOS = ["la tarjeta", "el aviso", "el historial"] as const;

test("desde la tarjeta, el aviso o el historial se abre el formulario de siempre con los datos puestos, sin mandar nada", async () => {
  for (const sitio of SITIOS) {
    const chat = await abrirChat();
    assert.equal(chat.formulario(), undefined, "sin tocar nada no se abre");
    const volver = chat.volver[sitio]();
    assert.ok(volver, `falta el botón en ${sitio}`);
    assert.equal(await volver(), null, sitio);
    const formulario = chat.formulario();
    assert.ok(formulario, `no se abrió desde ${sitio}`);
    assert.deepEqual(formulario.anterior, ANTERIOR);
    assert.deepEqual([formulario.product.id, formulario.productRevision], [TAZA.id, 4]);
    formulario.onClose();
    assert.equal(chat.formulario(), undefined);
  }
});

test("con el chat cerrado, la venta por confirmar se cancela desde su mensaje, o al final si ese mensaje no se ve", async () => {
  const pendiente = { status: "pending_confirmation", canReject: true } as const;
  for (const [porCancelar, enSuMensaje] of [[venta(pendiente), 1], [otraVenta(pendiente), 0]] as const) {
    const chat = await abrirChat({ porCancelar });
    const [tarjeta, ...otras] = chat.tarjetas();
    assert.equal(otras.length, 0, "una sola vez");
    assert.equal(tarjeta?.operation, porCancelar);
    assert.deepEqual([tarjeta?.sinConversacion, tarjeta?.disabled, tarjeta?.onVolverAPedir], [true, false, undefined]);
    assert.equal(chat.tarjetas(chat.fila(PROPUESTA)?.children).length, enSuMensaje);
    // Una venta que ya no se puede leer se queda como lo que dice su mensaje; el aviso, una vez y arriba.
    assert.equal(textoDe(chat.fila(PROPUESTA)?.children).includes(PROPUESTA.texto), !enSuMensaje);
    assert.equal(buscarElementos([chat.fila(PROPUESTA)?.children], "p").some((p) => textoDe(p).includes(CHAT_CERRADO)), false);
    const alertas = chat.alertas();
    assert.equal(alertas.length, 1);
    assert.equal(textoDe(alertas[0]?.children).trim(), CHAT_CERRADO);
    assert.equal(buscarElementos([alertas[0]?.children], "button").length, 0, "volver a pedirlas no serviría");
  }
});

test("la venta que queda por cancelar en un chat cerrado no se ofrece pagarla ni volver a pedirla", async () => {
  const porPagar = venta({ status: "pending_confirmation", canReject: true });
  const [conChat] = (await abrirChat({ operaciones: [porPagar], pagos: "leídos", sePuedePagar: true })).tarjetas();
  assert.deepEqual([conChat?.ofrecePago, !!conChat?.pago], [true, true]);
  const [sinChat] = (await abrirChat({ porCancelar: porPagar, pagos: "leídos", sePuedePagar: true })).tarjetas();
  assert.deepEqual([sinChat?.ofrecePago, sinChat?.pago], [false, undefined]);
  // Venció mientras se veía.
  const [vencida] = (await abrirChat({ porCancelar: venta() })).tarjetas();
  assert.equal(vencida?.onVolverAPedir, undefined);
});

test("cuando el chat se cierra ya no se ofrece vender, ni se queda abierto lo que estaba a medias", async () => {
  type Abierto = Awaited<ReturnType<typeof abrirChat>>;
  const aLaVista = (chat: Abierto) => [
    chat.enLaCabecera() && "Confirmar venta",
    ...["Cambiar producto", "Cerrar selección"].filter((nombre) => chat.boton(nombre)),
    chat.formulario() && "el formulario",
    chat.selector() && "el selector",
    ...SITIOS.filter((sitio) => chat.volver[sitio]()),
    ...chat.estados().filter((texto) => texto.includes("Revisa la selección")),
  ].filter(Boolean);
  for (const [caso, escena, tocar, antes] of [
    ["sin nada abierto", {}, nada, ["Confirmar venta", "Cambiar producto", ...SITIOS]],
    ["con una venta por confirmar", { operaciones: [venta({ status: "pending_confirmation" })] }, nada, ["Confirmar venta", "Cambiar producto"]],
    ["con el formulario", {}, (chat) => chat.confirmarVenta(), ["Confirmar venta", "Cambiar producto", "el formulario", ...SITIOS]],
    ["con el selector", {}, (chat) => chat.boton("Cambiar producto")(), ["Confirmar venta", "Cerrar selección", "el selector", ...SITIOS]],
  ] as Array<[string, Escena, (chat: Abierto) => void, string[]]>) {
    const chat = await abrirChat(escena);
    tocar(chat);
    assert.deepEqual(aLaVista(chat), antes, caso);
    chat.seCierra();
    assert.deepEqual(aLaVista(chat), [], caso);
    assert.deepEqual(chat.alertas().map((p) => textoDe(p.children).trim()), [CHAT_CERRADO], `${caso}: un solo aviso`);
  }
});

test("con el chat abierto no se vuelve a pedir su página: se pide la siguiente, al salir", async () => {
  const chat = await abrirChat();
  assert.equal(chat.refrescos(), 0);
  chat.salir();
  assert.equal(chat.refrescos(), 1);
});

test("«Confirmar venta» se sigue abriendo sin datos de otra venta", async () => {
  const chat = await abrirChat();
  await chat.volver["la tarjeta"]()?.();
  chat.confirmarVenta();
  assert.equal(chat.formulario(), undefined, "abierto, lo cierra");
  chat.confirmarVenta();
  assert.ok(chat.formulario());
  assert.equal(chat.formulario()?.anterior, undefined);
});

test("con «Confirmar venta» ya abierto, volver a pedirla lo empieza de nuevo con sus datos", async () => {
  const chat = await abrirChat();
  chat.confirmarVenta();
  const deSiempre = chat.claveDelFormulario();
  assert.ok(deSiempre);
  await chat.volver["la tarjeta"]()?.();
  assert.deepEqual(chat.formulario()?.anterior, ANTERIOR);
  assert.notEqual(chat.claveDelFormulario(), deSiempre);
});

test("si el chat va por otro producto, primero lo cambia y abre con el de la venta", async () => {
  const chat = await abrirChat({ producto: PLATO, elegir: async () => ({ data: { product: TAZA, revision: 5 } }) });
  chat.boton("Cambiar producto")();
  assert.ok(chat.selector(), "el selector estaba abierto");
  assert.equal(await chat.volver["el aviso"]()?.(), null);
  assert.deepEqual(chat.elegidas, [{ chatId: CHAT, productId: TAZA.id, expectedRevision: 4 }]);
  const formulario = chat.formulario();
  assert.deepEqual([formulario?.product.id, formulario?.productRevision, formulario?.anterior], [TAZA.id, 5, ANTERIOR]);
  assert.equal(chat.selector(), undefined, "el selector le quita sitio al formulario");
});

test("si no se pudo cambiar el producto dice por qué, no abre nada, y el siguiente toque va con el chat al día", async () => {
  const cambio = { error: "El producto del chat cambió. Actualiza la selección y revisa los datos.", code: "PRODUCT_CHANGED" };
  const respuestas: object[] = [cambio, { data: { product: TAZA, revision: 8 } }];
  const chat = await abrirChat({ producto: PLATO, elegir: async () => respuestas.shift()! });
  // Mientras tanto, la otra persona cambió el producto.
  chat.servidor.revision = 7;
  assert.equal(await chat.volver["la tarjeta"]()?.(), cambio.error);
  await asentar();
  assert.equal(chat.formulario(), undefined);
  assert.equal(await chat.volver["la tarjeta"]()?.(), null);
  assert.deepEqual(chat.elegidas.map((e) => (e as { expectedRevision: number }).expectedRevision), [4, 7]);
  assert.equal(chat.formulario()?.productRevision, 8);
});

test("un corte se dice en español, sin hablar de un envío que no hubo", async () => {
  for (const [caso, elegir, esperado] of [
    ["sin red", () => Promise.reject(new TypeError("Failed to fetch")), /^No pudimos abrir la confirmación\. /],
    ["sin respuesta de la base", async () => ({ error: "No se pudo comprobar el resultado. Reintenta el mismo envío.", code: "UNAVAILABLE" }), /^No pudimos abrir la confirmación\. /],
    ["no contestó a tiempo", () => Promise.reject(new DOMException("signal is aborted without reason", "AbortError")), /^No pudimos abrir la confirmación\. /],
  ] as Array<[string, () => Promise<object>, RegExp]>) {
    const chat = await abrirChat({ producto: PLATO, elegir });
    const motivo = await chat.volver["la tarjeta"]()?.();
    assert.match(String(motivo), esperado, caso);
    assert.equal(chat.formulario(), undefined, caso);
  }
});

test("si las ventas del chat no cargaron, lo dice en vez de quedarse sin hacer nada, y si fallaron las vuelve a pedir", async () => {
  for (const [ventas, pide] of [["loading", 0], ["error", 1]] as const) {
    const chat = await abrirChat({ ventas });
    const antes = chat.lecturasDeVentas();
    assert.match(String(await chat.volver["la tarjeta"]()?.()), /confirmaciones/, ventas);
    assert.equal(chat.lecturasDeVentas() - antes, pide, ventas);
    assert.equal(chat.formulario(), undefined);
  }
});

test("no se ofrece donde no se puede: otra venta por confirmar, un pago con tarjeta o la publicación en pausa", async () => {
  for (const [caso, escena] of [
    ["otra venta por confirmar", { operaciones: [venta(), otraVenta({ status: "pending_confirmation", productId: PLATO.id })] }],
    ["un pago con tarjeta", { conPago: true }],
    ["la publicación del chat está en pausa", { producto: producto({ estatus: "pausado" }) }],
  ] as Array<[string, Escena]>) {
    const chat = await abrirChat(escena);
    for (const sitio of SITIOS) assert.equal(chat.volver[sitio](), undefined, `${caso}, en ${sitio}`);
    assert.ok(chat.aviso(VENCIDA), `${caso}: el aviso sigue`);
  }
});

test("con los pagos encendidos, el botón sale cuando ya se sabe que la venta no lleva uno", async () => {
  const seOfrece = async (escena: Escena) => {
    const chat = await abrirChat(escena);
    return SITIOS.map((sitio) => !!chat.volver[sitio]());
  };
  assert.deepEqual(await seOfrece({ pagos: "sin leer" }), [false, false, false], "todavía no se sabe");
  assert.deepEqual(await seOfrece({ pagos: "leídos", conPago: true }), [false, false, false]);
  assert.deepEqual(await seOfrece({ pagos: "leídos" }), [true, true, true]);
});

test("en el chat de otra cuenta los avisos se leen y no llevan botón", async () => {
  const chat = await abrirChat({ deOtraCuenta: true });
  assert.equal(chat.aviso(VENCIDA)?.texto, VENCIDA.texto);
  assert.equal(chat.volver["el aviso"](), undefined);
});

test("mientras se comprueban las ventas del chat, el botón del aviso está apagado", async () => {
  const apagado = async (listas: boolean) => {
    const chat = await abrirChat({ listas });
    return buscarElementos([chat.aviso(VENCIDA)?.children], chat.Boton)[0]?.props?.disabled;
  };
  assert.deepEqual([await apagado(false), await apagado(true)], [true, false]);
});

test("los avisos de una venta por confirmar salen centrados, con el texto de la base y sin responder ni reportar", async () => {
  const chat = await abrirChat();
  for (const m of [POR_VENCER, VENCIDA]) {
    assert.match(String(chat.fila(m)?.className), /justify-center/, m.id);
    assert.deepEqual([chat.aviso(m)?.texto, chat.aviso(m)?.creadoAt], [m.texto, m.created_at]);
    assert.equal(buscarPorProp(chat.fila(m)?.children, "targetType", "message").length, 0);
  }
  const botones = (m: Mensaje) => buscarElementos([chat.aviso(m)?.children], chat.Boton).length;
  assert.deepEqual([botones(POR_VENCER), botones(VENCIDA)], [0, 1], "el recordatorio no lleva botón");
  // La tarjeta de la venta puede quedar muchos mensajes atrás: la del aviso se pide por su mensaje.
  assert.ok(chat.pedidas().includes(VENCIDA.id));
});

test("al volver a pedirla desde el historial, se cierra y el foco se queda en el formulario", async () => {
  const chat = await abrirChat();
  const enfocado = espia();
  chat.boton("Abrir historial de ventas del chat")({ currentTarget: { focus: enfocado } });
  assert.equal(chat.historial().open, true);
  await chat.volver["el historial"]()?.();
  assert.equal(chat.historial().open, false);
  // El formulario toma el foco al abrirse; al terminar de cerrarse, el historial no se lo quita.
  chat.documento.activeElement = { id: "sale-form-title" };
  chat.historial().onRestoreFocus();
  assert.equal(enfocado.llamadas.length, 0);
  // Cerrado sin más, el foco vuelve a donde estaba.
  chat.documento.activeElement = null;
  chat.historial().onRestoreFocus();
  assert.equal(enfocado.llamadas.length, 1);
});

/** El formulario real. `abrir` lo monta de nuevo, con la misma memoria de borradores que tendría la página. */
async function formularios() {
  const enviadas: Array<Record<string, unknown>> = [];
  const { react, pintar, correrEfectos, desmontar } = hooks();
  const { SaleConfirmationForm } = await cargarReal<Formulario>("app/(marketplace)/chat/[id]/sale-confirmation-form.tsx", {
    stubs: {
      react,
      "@/lib/chat/proponer-venta": { proponerVenta: async (datos: Record<string, unknown>) => { enviadas.push(datos); return { confirmation: { id: OTRA_VENTA }, repeated: false }; } },
      sonner: { toast: { error: (texto: string) => assert.fail(texto) } },
      "./sale-confirmation-form.module.css": { default: {} },
    },
  });
  const abrir = async (product: Producto, anterior?: VentaAnterior) => {
    desmontar();
    const enfocado = espia();
    const props = { chatId: CHAT, currentUserId: COMPRA, product, productRevision: 4, onClose: nada, anterior };
    const arbol = () => pintar(() => SaleConfirmationForm(props));
    const titulo = buscarPorProp(arbol(), "id", "sale-form-title")[0]?.ref as { current: unknown } | undefined;
    if (titulo) titulo.current = { focus: enfocado };
    const asentado = async () => { correrEfectos(); await asentar(); arbol(); correrEfectos(); };
    await asentado();
    const campo = (id: string) => buscarPorProp(arbol(), "id", id)[0] as undefined | { value: string; onChange: (e: object) => void };
    return {
      arbol, enfocado,
      valores: () => ["sale-price", "sale-quantity", "sale-notes"].map((id) => campo(id)?.value),
      total: () => textoDe(buscarElementos(arbol(), "output")),
      escribir: async (id: string, value: string) => { campo(id)?.onChange({ target: { value } }); arbol(); await asentado(); },
      enviar: async () => { await (buscarElementos(arbol(), "form")[0]?.props?.onSubmit as (e: object) => Promise<void>)({ preventDefault: nada }); },
    };
  };
  return { abrir, enviadas };
}

test("el formulario trae los datos de la venta que venció, y solo se manda al enviarlo", async () => {
  const { abrir, enviadas } = await formularios();
  const formulario = await abrir(TAZA, ANTERIOR);
  assert.deepEqual(formulario.valores(), ["300", "2", "Con caja"]);
  assert.match(textoDe(formulario.arbol()), /Revísalos antes de enviar/);
  assert.equal(enviadas.length, 0);
  await formulario.enviar();
  assert.deepEqual(enviadas.map(({ idempotencyKey, ...datos }) => [typeof idempotencyKey, datos]), [
    ["string", { productId: TAZA.id, chatId: CHAT, precioAcordado: 300, cantidad: 2, notas: "Con caja", expectedRevision: 4 }],
  ]);
});

test("sin datos de otra venta, el formulario es el de siempre", async () => {
  const formulario = await (await formularios()).abrir(TAZA);
  assert.deepEqual(formulario.valores(), ["180", "1", ""]);
  assert.doesNotMatch(textoDe(formulario.arbol()), /Revísalos/);
  assert.equal(formulario.enfocado.llamadas.length, 0);
});

test("lo que la venta anterior no traía sale como siempre", async () => {
  const formulario = await (await formularios()).abrir(TAZA, { id: VENTA, total: null, cantidad: 3, notas: null });
  assert.deepEqual(formulario.valores(), ["180", "3", ""]);
});

test("con precio fijo, el total es el de hoy por la cantidad de la venta anterior", async () => {
  const { abrir, enviadas } = await formularios();
  const formulario = await abrir(producto({ precio_negociable: false }), ANTERIOR);
  assert.match(formulario.total(), /\$360 MXN total/);
  await formulario.enviar();
  assert.equal(enviadas[0]?.precioAcordado, 360);
});

test("al volver a pedirla el foco sube al formulario, que se abre arriba de la conversación", async () => {
  const formulario = await (await formularios()).abrir(TAZA, ANTERIOR);
  assert.equal(formulario.enfocado.llamadas.length, 1);
  assert.equal(buscarPorProp(formulario.arbol(), "id", "sale-form-title")[0]?.tabIndex, -1);
});

test("lo que se cambia al volver a pedirla se conserva, y no se mezcla con «Confirmar venta» ni con otra venta", async () => {
  const { abrir } = await formularios();
  await (await abrir(TAZA)).escribir("sale-notes", "De siempre");
  await (await abrir(TAZA, ANTERIOR)).escribir("sale-notes", "Sin caja");
  assert.deepEqual((await abrir(TAZA, { ...ANTERIOR })).valores(), ["300", "2", "Sin caja"]);
  assert.deepEqual((await abrir(TAZA)).valores(), ["180", "1", "De siempre"]);
  assert.deepEqual((await abrir(TAZA, { ...ANTERIOR, id: OTRA_VENTA, cantidad: 5 })).valores(), ["300", "5", "Con caja"]);
});
