/**
 * El chat abierto y los pagos de sus ventas: cuando algo cambia del otro lado, la tarjeta se vuelve a leer
 * sin recargar, y los avisos que escribe la base salen centrados y no como mensaje de la otra persona.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { SESION_CERRADA } from "../auth/aviso-de-cierre";
import { buscarElementos, buscarPorProp, cargarReal } from "../pruebas/cargar-real";
import { textoDe } from "../pruebas/pintar-cliente";
import { MENSAJE_OTRA_VERSION } from "../sin-lanzar";

type Modulo = typeof import("../../app/(marketplace)/chat/[id]/chat-window");
type Props = Parameters<Modulo["ChatWindow"]>[0];
type Mensaje = Props["initialMessages"][number];
type Cambio = { eventType: string; new?: object; old?: object };

const nada = () => {};
const PagosSinVentas = () => null;
const Historial = () => null;
const Tarjeta = () => null;
const asentar = () => new Promise((listo) => setTimeout(listo, 5));
const PROPS: Props = {
  chatId: "c1", currentUserId: "u1", isBuyer: true, otherUser: null, product: null, productRevision: 0,
  initialMessages: [], initialSaleConfirmations: [], deletedAt: null,
};
const mensaje = (message_type: string, texto: string): Mensaje => ({
  id: "m1", chat_id: "c1", autor_id: "u2", texto, attachments: [], created_at: "2026-12-22T15:00:00+00:00",
  leido_por_comprador: false, leido_por_vendedor: true, message_type,
});

/** La pantalla real del chat con su suscripcion en vivo corriendo; `llega` hace de Supabase Realtime. */
async function abrirChat(iniciales: Mensaje[] = [], ventas: { error: string | null; operations?: object[] } = { error: null }, porVenta = new Map<string, object>(), anteriores: { error?: string } = {}, bandera = false) {
  const oyentes: Array<{ evento: string; tabla: string; cb: (cambio: Cambio) => void }> = [];
  const lecturas = { pagos: 0, operaciones: 0 };
  const tocados: string[] = [];
  const memoria: unknown[] = [];
  let turno = 0;
  let efectos: Array<() => unknown> = [];
  const recordar = (crear: () => unknown) => {
    const n = turno++;
    if (!(n in memoria)) memoria[n] = crear();
    return n;
  };
  const valorDe = (v: unknown, previo?: unknown) => (typeof v === "function" ? v(previo) : v);
  const canal = {
    on: (_tipo: string, filtro: { event: string; table: string }, cb: (cambio: Cambio) => void) => {
      oyentes.push({ evento: filtro.event, tabla: filtro.table, cb });
      return canal;
    },
    subscribe: () => canal,
  };
  const conOyentes = { addEventListener: nada, removeEventListener: nada };
  const modulo = await cargarReal<Modulo>("app/(marketplace)/chat/[id]/chat-window.tsx", {
    globales: { window: conOyentes, document: { ...conOyentes, visibilityState: "visible" }, navigator: { onLine: true } },
    stubs: {
      react: {
        useState: (inicial: unknown) => {
          const n = recordar(() => valorDe(inicial));
          return [memoria[n], (v: unknown) => { memoria[n] = valorDe(v, memoria[n]); }];
        },
        useRef: (inicial: unknown) => memoria[recordar(() => ({ current: inicial }))],
        useMemo: (crear: () => unknown) => crear(),
        useCallback: (fn: unknown) => fn,
        useEffect: (efecto: () => unknown) => void efectos.push(efecto),
        useLayoutEffect: nada,
        useTransition: () => [false, (fn: () => unknown) => void fn()],
      },
      "next/navigation": { useRouter: () => ({ refresh: nada }) },
      "@/hooks/use-respuestas-rapidas": { useRespuestasRapidas: () => ({ sugeridas: [], indice: 0 }) },
      "@/hooks/use-infinite-cursor": { useInfiniteCursor: () => ({ items: iniciales, appendLive: nada, removeItem: nada, setItems: nada, loadMore: nada, ...anteriores }) },
      "@/hooks/use-deferred-sales": { useDeferredSales: () => ({ sales: [], status: "ready", updateLive: nada, applySnapshot: nada, failed: nada }) },
      "@/hooks/use-chat-operations": { useChatOperations: () => ({ operations: [], history: [], nextCursor: null, ready: true, isPending: () => false, errorFor: nada, ...ventas, refresh: () => { lecturas.operaciones++; }, actualizar: () => { tocados.push("actualizar"); } }) },
      "@/lib/auth/sesion-cerrada": { irAEntrar: () => { tocados.push("entrar"); } },
      "@/hooks/use-pagos-de-operaciones": { usePagosDeOperaciones: () => ({ porVenta, vuelta: 7, refrescar: () => { lecturas.pagos++; } }) },
      "@/components/pagos/pagos-sin-ventas": { PagosSinVentas },
      "./chat-sales-history-drawer": { ChatSalesHistoryDrawer: Historial },
      "./chat-operation-card": { ChatOperationCard: Tarjeta },
      "@/lib/pagos/flag": { pagosHabilitado: () => bandera },
      "@/lib/supabase/client": { createClient: () => ({ channel: () => canal }) },
      "@/lib/chat/attachments": { CHAT_BUCKET: "chat", leerAdjuntos: (adjuntos: unknown) => adjuntos, subirAdjuntos: nada },
      "@/lib/realtime/canales-gestionados": {
        canalesGestionados: () => ({
          registrar: (_nombre: string, crear: (i: { vigente: () => boolean }) => unknown) => {
            crear({ vigente: () => true });
            return nada;
          },
          reintentar: nada,
        }),
        refrescoCoalescido: (leer: () => Promise<void>) => ({ solicitar: () => void leer(), cancelar: nada }),
      },
      "@/lib/realtime/recuperacion-conexion": {
        recuperacionConexion: () => ({ esperando: nada, estado: nada, pausar: nada, reintentar: nada, confirmada: nada, falloConsulta: nada, cancelar: nada }),
      },
      "@/lib/net/reintento-solo": { reintentoSolo: () => ({ fallo: nada, exito: nada, parar: nada }) },
      // La primera reconciliacion se queda en camino: aqui solo interesa lo que llega en vivo.
      "@/lib/realtime/reconciliar-chat": { reconciliarChat: () => new Promise(nada), recuperarVentasChat: async () => [], fusionarMensajes: (previos: unknown) => previos, ultimoConfirmado: () => null },
    },
    aislarEntrada: { reales: ["@/lib/auth/aviso-de-cierre", "@/lib/pagos/oferta", "@/lib/pagos/flag", "@/lib/pagos/reembolsos", "@/components/pagos/aviso-de-pago", "@/lib/chat/envio-sin-confirmar", "@/lib/perfil/confianza", "@/lib/utils", "@/hooks/use-seguir-lo-ultimo", "@/lib/chat/operations", "@/lib/chat/venta-vencida"] },
  });
  const pintar = () => {
    turno = 0;
    efectos = [];
    return modulo.ChatWindow({ ...PROPS, initialMessages: iniciales });
  };
  pintar();
  for (const efecto of efectos) efecto();
  await asentar();
  Object.assign(lecturas, { pagos: 0, operaciones: 0 });
  return {
    pintar,
    lecturas,
    tocados,
    llega: async (tabla: string, evento: string, cambio: Omit<Cambio, "eventType">) => {
      const oyente = oyentes.find((o) => o.tabla === tabla && (o.evento === evento || o.evento === "*"));
      assert.ok(oyente, `el chat no escucha ${evento} de ${tabla}`);
      oyente.cb({ eventType: evento, ...cambio });
      await asentar();
    },
  };
}

test("cuando la venta cambia se vuelve a leer su pago: al crear la orden el vendedor deja de ver los botones viejos", async () => {
  const chat = await abrirChat();
  await chat.llega("sale_confirmations", "UPDATE", { new: { id: "v1", status: "pending_confirmation", modo_cobro: "protegido" } });
  assert.deepEqual(chat.lecturas, { pagos: 1, operaciones: 1 });
});

test("si los mensajes anteriores no cargan porque VICINO se actualizó, el chat ofrece actualizar", async () => {
  const chat = await abrirChat([], { error: null }, new Map(), { error: MENSAJE_OTRA_VERSION });
  assert.equal(buscarPorProp(chat.pintar(), "mensaje", MENSAJE_OTRA_VERSION).length, 1);
  assert.deepEqual(buscarPorProp((await abrirChat()).pintar(), "mensaje", MENSAJE_OTRA_VERSION), []);
});

test("si las ventas no se pudieron leer, arriba se ofrece actualizarlas; si fue porque la sesión se cerró, entrar", async () => {
  for (const [error, boton, hace] of [
    ["No se pudo comprobar el estado. Reintenta.", "Actualizar operaciones", "actualizar"],
    [SESION_CERRADA, "Entrar", "entrar"],
  ] as const) {
    const chat = await abrirChat([], { error });
    const aviso = buscarPorProp(chat.pintar(), "role", "alert").find(({ children }) => textoDe(children).startsWith(error));
    assert.equal(textoDe(aviso?.children), `${error} ${boton}`);
    (buscarElementos(aviso?.children, "button")[0]?.props?.onClick as () => void)();
    assert.deepEqual(chat.tocados, [hace]);
  }
});

test("cualquier aviso de pago vuelve a leer la tarjeta; un mensaje de una persona no", async () => {
  const chat = await abrirChat();
  for (const tipo of ["pago_apartado", "pago_cobrado", "pago_cancelado", "pago_reclamo_respondido"]) {
    const antes = chat.lecturas.pagos;
    await chat.llega("messages", "INSERT", { new: mensaje(tipo, "Pago al recibir.") });
    assert.equal(chat.lecturas.pagos, antes + 1, tipo);
  }
  const antes = chat.lecturas.pagos;
  await chat.llega("messages", "INSERT", { new: mensaje("user_text", "Ya voy") });
  assert.equal(chat.lecturas.pagos, antes);
});

test("un aviso de pago sale centrado con el texto que escribio la base", async () => {
  const texto = "Pago al recibir: se canceló. El banco libera el monto apartado.";
  const chat = await abrirChat([mensaje("pago_cancelado", texto)]);
  const fila = buscarPorProp(chat.pintar(), "data-message-id", "m1")[0];
  assert.ok(fila, "no sale el aviso");
  assert.match(String(fila.className), /justify-center/);
  const aviso = (fila.children as { type: (p: object) => unknown; props: object });
  assert.match(JSON.stringify(aviso.type(aviso.props)), new RegExp(texto.replaceAll(".", "\\.")));
  assert.equal(buscarElementos(fila, "button").length, 0, "no hay nada que responder ni que reportar");
});

test("si el chat no puede leer sus ventas (un bloqueo), los pagos se leen aparte y siguen a la vista", async () => {
  const aviso = [mensaje("pago_cancelado", "Pago al recibir: se canceló.")];
  const sinVentas = { error: "No se pudieron consultar las operaciones. Reintenta." };
  const chat = await abrirChat(aviso, sinVentas);
  const [pagos, ...mas] = buscarElementos(chat.pintar(), PagosSinVentas).map((e) => e.props as { chatId: string; userId: string; vuelta: number; onCambio: () => void });
  assert.ok(pagos && mas.length === 0, "una sola vez");
  assert.deepEqual([pagos.chatId, pagos.userId, pagos.vuelta], ["c1", "u1", 7]);
  pagos.onCambio();
  assert.equal(chat.lecturas.pagos, 1);
  assert.equal(buscarElementos((await abrirChat(aviso)).pintar(), PagosSinVentas).length, 0, "con sus ventas leidas, cada pago va en su tarjeta");
  const conVentas = { ...sinVentas, operations: [{ saleId: "v1", kind: "product", status: "accepted" }] };
  assert.equal(buscarElementos((await abrirChat(aviso, conVentas)).pintar(), PagosSinVentas).length, 0, "si falla al releer, las tarjetas de antes siguen ahi: el pago saldria dos veces");
});

test("apagar la bandera de la web no le esconde al vendedor un pago en curso, ni a los demas chats les cuesta una consulta", async () => {
  // Con un bloqueo, el vendedor tampoco lee el aviso «pago_apartado»: lo firma la otra persona. Sin la tarjeta no hay donde teclear el codigo.
  const chat = await abrirChat([], { error: "No se pudieron consultar las operaciones. Reintenta." });
  assert.equal(buscarElementos(chat.pintar(), PagosSinVentas).length, 1);
  assert.equal(buscarElementos((await abrirChat()).pintar(), PagosSinVentas).length, 0);
});

test("la tarjeta del pago recibe si la revision la abrio el banco", async () => {
  const op = { id: "v1", intentMessageId: "m1", saleId: "v1", status: "accepted", kind: "product", buyerId: "u1", sellerId: "u2" };
  const orden = { id: "o1", buyer_id: "u1" };
  for (const disputaDelBanco of [true, false]) {
    const chat = await abrirChat([mensaje("purchase_intent", "Quiere comprar")], { error: null, operations: [op] }, new Map([["v1", { orden, disputaDelBanco }]]));
    const [tarjeta] = buscarElementos(chat.pintar(), Tarjeta);
    const { pago } = tarjeta?.props as unknown as { pago: { props: { orden: object; disputaDelBanco: boolean } } };
    assert.deepEqual([pago.props.orden, pago.props.disputaDelBanco], [orden, disputaDelBanco]);
  }
});

test("la tarjeta y el historial saben cuánto se devolvió de una venta", async () => {
  const op = { id: "v1", intentMessageId: "m1", saleId: "v1", status: "completed", kind: "product", buyerId: "u1", sellerId: "u2" };
  const orden = { buyer_id: "u1", monto_capturado: 20_000, monto_reembolsado: 5_000 };
  const chat = await abrirChat([mensaje("purchase_intent", "Quiere comprar")], { error: null, operations: [op] }, new Map([["v1", { orden }]]));
  const arbol = chat.pintar();
  const [tarjeta] = buscarElementos(arbol, Tarjeta);
  const { reembolso } = buscarElementos(arbol, Historial)[0]?.props as unknown as { reembolso: (op: { saleId: string | null }) => object | null };
  const devuelto = { devuelto: 5_000, queda: 15_000 };
  assert.deepEqual([tarjeta?.props?.reembolso, reembolso(op), reembolso({ saleId: null })], [devuelto, devuelto, null]);
});

test("el historial sabe que ventas llevan un pago: en esas no se confirma ni se rechaza por el camino de siempre", async () => {
  const chat = await abrirChat([], undefined, new Map([["con-orden", { orden: {} }], ["sin-orden", { orden: null }]]));
  const [historial] = buscarElementos(chat.pintar(), Historial);
  const { tienePago } = historial?.props as unknown as { tienePago: (op: { saleId: string | null }) => boolean };
  assert.deepEqual(["con-orden", "sin-orden", "otra", null].map((saleId) => tienePago({ saleId })), [true, false, false, false]);
});

test("la tarjeta y el historial saben qué venta se puede pagar con tarjeta, y cuál todavía no se sabe", async () => {
  const venta = (saleId: string, mas: object = {}) => ({
    id: saleId, intentMessageId: `solicitud-${saleId}`, saleId, status: "accepted", kind: "product",
    buyerId: "u1", sellerId: "u2", sellerConfirmed: true, buyerConfirmed: false, ...mas,
  });
  const ventas = [venta("se-puede"), venta("no-se-puede"), venta("sin-leer"), venta("la-vende", { buyerId: "u2", sellerId: "u1" })];
  const porVenta = new Map([["se-puede", { orden: null, puedeOfrecer: true }], ["no-se-puede", { orden: null, puedeOfrecer: false }]]);
  const mensajes = ventas.map((op) => ({ ...mensaje("purchase_intent", "Quiere comprar"), id: op.intentMessageId }));
  const enPantalla = async (bandera: boolean) => {
    const chat = await abrirChat(mensajes, { error: null, operations: ventas }, porVenta, {}, bandera);
    const arbol = chat.pintar();
    const [historial] = buscarElementos(arbol, Historial);
    const { ofrecePago } = historial?.props as unknown as { ofrecePago: (op: object) => boolean | null };
    const tarjetas = buscarElementos(arbol, Tarjeta).map((t) => (t.props as { ofrecePago: boolean | null }).ofrecePago);
    assert.deepEqual(ventas.map(ofrecePago), tarjetas, "los dos dicen lo mismo");
    return tarjetas;
  };
  assert.deepEqual(await enPantalla(true), [true, false, null, false]);
  assert.deepEqual(await enPantalla(false), [false, false, false, false], "con los pagos apagados, como siempre");
});

test("la venta que se volvió a pedir también sabe que se puede pagar con tarjeta, y la que venció ya no se ofrece", async () => {
  const venta = (saleId: string, status: string, createdAt: string) => ({
    id: saleId, intentMessageId: `propuesta-${saleId}`, saleId, status, createdAt, source: "manual", kind: "product",
    productId: "taza", product: { id: "taza" }, buyerId: "u1", sellerId: "u2", sellerConfirmed: true, buyerConfirmed: false,
  });
  const vencida = venta("vencida", "expired", "2026-12-20T15:00:00.000Z");
  const nueva = venta("nueva", "pending_confirmation", "2026-12-23T15:00:00.000Z");
  const enPantalla = async (...ventas: Array<typeof nueva>) => {
    const mensajes = ventas.map((op) => ({ ...mensaje("sale_proposed", "Propuse una venta."), id: op.intentMessageId }));
    const porVenta = new Map(ventas.map((op) => [op.saleId, { orden: null, puedeOfrecer: op === nueva }]));
    const chat = await abrirChat(mensajes, { error: null, operations: ventas }, porVenta, {}, true);
    return buscarElementos(chat.pintar(), Tarjeta).map((t) => {
      const { ofrecePago, onVolverAPedir } = t.props as { ofrecePago: boolean | null; onVolverAPedir?: () => unknown };
      return [ofrecePago, typeof onVolverAPedir];
    });
  };
  assert.deepEqual(await enPantalla(vencida), [[false, "function"]]);
  assert.deepEqual(await enPantalla(vencida, nueva), [[false, "undefined"], [true, "undefined"]]);
});
