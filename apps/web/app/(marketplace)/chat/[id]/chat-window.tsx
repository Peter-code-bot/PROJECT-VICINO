"use client";

import { publicProfileName } from "@vicino/shared";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ElementType } from "react";
import { Button, Glass } from "glisse";
import { createClient } from "@/lib/supabase/client";
import { useCuentaDelChat } from "@/components/chat/cuenta-del-chat";
import type { AccionesDelChat } from "@/lib/chat/acciones-de-otra-cuenta";
import { atributosDeNavegacion } from "@/lib/chat/navegacion-del-chat";
import { nombreDeLaActiva } from "@/lib/chat/nombre-de-la-activa";
import { sinTextoDelFallo } from "@/lib/chat/sin-texto-del-fallo";
import { SESION_CERRADA } from "@/lib/auth/aviso-de-cierre";
import { conTope } from "@/lib/auth/con-tope";
import { irAEntrar } from "@/lib/auth/sesion-cerrada";
import { SIN_CONFIRMAR, esElEnvio, idGuardado, motivoDelRechazo, sinLosQueSiSalieron, type Envio } from "@/lib/chat/envio-sin-confirmar";
import { cambiarA, escribeComo, respondesComo, ventasSeManejanDesde } from "@/lib/chat/textos-de-cuenta";
import { useCuentas } from "@/lib/cuentas/use-cuentas";
import { canalesGestionados, refrescoCoalescido } from "@/lib/realtime/canales-gestionados";
import { recuperacionConexion } from "@/lib/realtime/recuperacion-conexion";
import { reconciliarChat, recuperarVentasChat, fusionarMensajes, ultimoConfirmado, ultimosMensajesPropios, type Cursor, type Intervalo } from "@/lib/realtime/reconciliar-chat";
import { formatPrice, formatRelativeTime, cleanDisplayName } from "@vicino/shared";
import { priceFallbackLabel } from "@/lib/price-mode";
import { ArrowUp, ChevronDown, ChevronLeft, Handshake, Check, CheckCheck, Loader2, Clock, MoreVertical } from "lucide-react";
import { cn } from "@/lib/utils";
import { sendMessage, getMessagesBefore } from "../actions";
import { attributionCaptureEnabled } from "@/lib/atribucion/flags";
import { hapticMedium } from "@/lib/haptics";
import { sinLanzar } from "@/lib/sin-lanzar";
import { useOptimisticMutation } from "@/hooks/use-optimistic-mutation";
import { useInfiniteCursor } from "@/hooks/use-infinite-cursor";
import { useDeferredSales, type SalesSeed } from "@/hooks/use-deferred-sales";
import { enLoUltimo, useSeguirLoUltimo } from "@/hooks/use-seguir-lo-ultimo";
import { useVisibleChatRead } from "@/hooks/use-visible-chat-read";
import type { SaleConfirmation } from "./sale-confirmation-card";
import { ChatOperationCard } from "./chat-operation-card";
import { useChatOperations } from "@/hooks/use-chat-operations";
import { operationForMessage } from "@/lib/chat/operations";
import type { ChatOperation, OperationCursor } from "@/lib/chat/operations";
import { esAvisoDeVenta, sePuedeVolverAPedir, type VentaAnterior } from "@/lib/chat/venta-vencida";
import { apuntarEnvio, juntarConLaCaja, recuperarEscrito, terminarEnvio } from "@/lib/chat/borrador-guardado";
import { forgetChatViewState, guardarLoEscrito, readChatViewState, saveChatDraft, saveChatViewState } from "@/lib/chat/view-state";
import { ChatSalesHistoryDrawer } from "./chat-sales-history-drawer";
import { SaleConfirmationForm, olvidarVentasEnDuda } from "./sale-confirmation-form";
import { ChatProductSelector } from "./chat-product-selector";
import { AvisoDeVenta, BotonVolverAPedir } from "./venta-vencida";
import { UnidadEnElChat } from "./unidad-en-el-chat";
import { productoElegible, reconciliarProducto, type ProductoActivoChat, type ProductoChat } from "@/lib/chat/producto-activo";
import { elegirProducto } from "@/lib/chat/producto-del-chat";
import { ReportMenuButton } from "@/components/moderation/report-menu-button";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
// El Button de components/ui; el de glisse (arriba) es el de la cabecera.
import { Button as UiButton } from "@/components/ui/button";
import { UserAvatar } from "@/components/ui/user-avatar";
import { SelloVerificado } from "@/components/shared/sello-verificado";
import { cortarTexto } from "@/lib/cortar-texto";
import { reintentoSolo } from "@/lib/net/reintento-solo";
import { leerConfianza } from "@/lib/perfil/confianza";
import { inicialDeNombre } from "@/lib/perfil/inicial-de-nombre";
import { rutaDeFicha } from "@/lib/navigation/ruta-de-ficha";
import { posterUrl } from "@/lib/video-thumbnail";
import Link from "next/link";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { CHAT_BUCKET, leerAdjuntos, subirAdjuntos } from "@/lib/chat/attachments";
import { useFirmasAdjuntos } from "@/hooks/use-firmas-adjuntos";
import { MessagePhotos } from "./message-photos";
import { PhotoPickerButton, PhotoTray, admitirFotos } from "./photo-tray";
import { BotonDeRespuestas, HojaDeRespuestas, SugerenciasDeRespuestas } from "./respuestas-rapidas";
import { useRespuestasRapidas } from "@/hooks/use-respuestas-rapidas";
import { BotonDeFicha, HojaDeFicha } from "./ficha-de-cliente";
import { useFichaDeCliente } from "@/hooks/use-ficha-de-cliente";
import { FICHAS_DE_CLIENTE_ACTIVAS } from "@/lib/chat/bandera-fichas";
import { MAX_ADJUNTOS_POR_MENSAJE, type ChatAttachment } from "@vicino/shared";
import { usePagosDeOperaciones } from "@/hooks/use-pagos-de-operaciones";
import { pagosHabilitado } from "@/lib/pagos/flag";
import { esAvisoDePago, ventaCandidata } from "@/lib/pagos/oferta";
import { reembolsoDe } from "@/lib/pagos/reembolsos";
import { AvisoDePago } from "@/components/pagos/aviso-de-pago";
import { BotonPagarAlRecibir } from "@/components/pagos/boton-pagar-al-recibir";
import { OrdenPagoCard } from "@/components/pagos/orden-pago-card";
import { PagosSinVentas } from "@/components/pagos/pagos-sin-ventas";

// A5.1: initial SSR fetch page size. Must match lib/chat/cargar-chat.ts's .limit(50).
// If the initial fetch returns exactly INITIAL_PAGE_SIZE items, the chat
// MAY have older messages and the cursor is seeded with the oldest one.
// If fewer items were returned, the chat is shorter than a page and
// initialCursor is null (no load-older affordance).
const INITIAL_PAGE_SIZE = 50;
const LOAD_OLDER_PAGE_SIZE = 30;

/** Sin CuentaDelChatProvider se manda y se pagina como siempre: acciones de servidor con la cookie. */
const ACCIONES_DE_LA_ACTIVA: AccionesDelChat = { enviar: sendMessage, anteriores: getMessagesBefore };

// El aviso que el chat ya da cuando las fotos fallan sin un texto para la persona.
const AVISO_FOTOS = "No se pudieron enviar las fotos";

const NO_SE_ABRIO = "No pudimos abrir la confirmación. Revisa tu conexión e intenta de nuevo.";

/** El formulario que se abrió: para qué producto, con qué revisión del chat y, si se vuelve a pedir una venta vencida, cuál. */
interface VentaAMedias { productId: string; revision: number; anterior?: VentaAnterior }
const claveDeVenta = ({ productId, revision, anterior }: VentaAMedias) => `${revision}:${productId}:${anterior?.id ?? ""}`;

interface Message {
  id: string;
  chat_id: string;
  autor_id: string;
  texto: string;
  attachments: unknown;
  // Nulable en la base (tiene DEFAULT now(), asi que en la practica nunca lo
  // es, pero el tipo no puede afirmar lo que la base no garantiza).
  created_at: string | null;
  leido_por_comprador: boolean | null;
  leido_por_vendedor: boolean | null;
  message_type?: string | null;
  intent_status?: string | null;
  publicacion_id?: string | null;
  sale_confirmation_id?: string | null;
  /** Solo en los globos que aun no son un mensaje guardado (id temp-). */
  envio?: Envio;
}

const idDelMensaje = (mensaje: Message): string => mensaje.id;
/** En su lugar va la tarjeta de la venta. */
const llevaTarjeta = (mensaje: Message): boolean => ["purchase_intent", "sale_proposed"].includes(mensaje.message_type ?? "");

export interface ChatWindowProps {
  chatId: string;
  inquiryProduct?: { id: string; titulo: string } | null;
  currentUserId: string;
  isBuyer: boolean;
  otherUser: { id: string; nombre: string; foto: string | null; trust_level: string; is_verified?: boolean | null } | null;
  product: ProductoChat | null;
  productRevision: number;
  initialMessages: Message[];
  initialSaleConfirmations: SaleConfirmation[];
  salesSeed?: Promise<SalesSeed>;
  readinessToken?: string;
  /** false: sin las marcas de NavigationMetrics. El chat de otra cuenta no mide (D15). */
  medirNavegacion?: boolean;
  buyIntentFailed?: boolean;
  missingPurchaseIntent?: boolean;
  deletedAt: string | null;
  /** Si algun participante tiene productos disponibles al cargar el chat.
   *  null = desconocido (fallo la consulta). */
  hayProductosDisponibles?: boolean | null;
}

/** La caja de escribir mide lo que su texto; el tope de cinco renglones lo pone su clase. */
function ajustarAlto(caja: HTMLTextAreaElement | null) {
  if (!caja) return;
  caja.style.height = "auto";
  caja.style.height = `${caja.scrollHeight}px`;
}

export function ChatWindow({
  chatId,
  inquiryProduct = null,
  currentUserId,
  isBuyer,
  otherUser,
  product: initialProduct,
  productRevision,
  initialMessages,
  initialSaleConfirmations,
  salesSeed,
  readinessToken,
  medirNavegacion,
  buyIntentFailed = false,
  missingPurchaseIntent = false,
  deletedAt,
  hayProductosDisponibles = null,
}: ChatWindowProps) {
  // null = la cuenta activa, como siempre. Con otra cuenta llegan su cliente,
  // sus acciones y su acuse de lectura (D10). Los memos dependen del campo que
  // leen, no del objeto: un valor del proveedor con otra identidad no los rehace.
  const cuenta = useCuentaDelChat();
  // El chat de una cuenta dormida (D10). Lo que solo hace la activa (vender,
  // elegir producto, reportar, abrir el perfil) pide cambiar de cuenta: aqui
  // una accion de servidor correria con la cookie de la activa. Las
  // operaciones no se consultan y sus mensajes van como texto (R8).
  const otraCuenta = cuenta?.esOtraCuenta ? cuenta : null;
  const accionesDeLaCuenta = cuenta?.acciones;
  const acciones = useMemo(
    () => (accionesDeLaCuenta ? sinTextoDelFallo(accionesDeLaCuenta) : ACCIONES_DE_LA_ACTIVA),
    [accionesDeLaCuenta],
  );
  const cuentas = useCuentas();
  const nombreQueResponde = cuenta ? cuenta.nombre : nombreDeLaActiva(cuentas, currentUserId);
  const [replyTo, setReplyTo] = useState<{ id: string; label: string } | null>(null);
  const chatAccessRef = useRef({ allowed: true });
  // A5.1: cursor-based load-older via the shared hook. The hook owns
  // the messages buffer; setItems is exposed for the FIFO temp-id
  // reclaim (Realtime INSERT echo) and the mark-as-read UPDATE handler
  // which need general setState semantics. appendLive/removeItem cover
  // the simple optimistic-send paths.
  const {
    items: messages,
    isLoading: isLoadingOlder,
    hasMore: hasOlder,
    error: loadOlderError,
    loadMore: loadOlder,
    appendLive: appendMessage,
    setItems: setMessages,
  } = useInfiniteCursor<Message, string>({
    action: async ({ cursor, limit }) => {
      const access = chatAccessRef.current;
      if (!access.allowed) return { items: [], nextCursor: null };
      // The hook only invokes the action when cursor !== null (gated by
      // hasMore). The non-null assertion is safe.
      const result = await acciones.anteriores(chatId, cursor as string, limit);
      if (!access.allowed || access !== chatAccessRef.current) return { items: [], nextCursor: null };
      return { items: result.items as Message[], nextCursor: result.nextCursor, error: result.error };
    },
    initialItems: initialMessages,
    initialCursor:
      initialMessages.length === INITIAL_PAGE_SIZE && initialMessages[0]
        ? initialMessages[0].created_at
        : null,
    limit: LOAD_OLDER_PAGE_SIZE,
    prepend: true,
    // Lo que ya trajo el tiempo real no se pinta otra vez al subir.
    getKey: idDelMensaje,
  });

  const { sales: saleConfirmations, status: salesStatus, updateLive: setSaleConfirmations,
    applySnapshot: applySalesSnapshot, failed: salesFailed } = useDeferredSales(initialSaleConfirmations, salesSeed);
  const [retryingSales, setRetryingSales] = useState(false);
  // Lo que quedo a medias la ultima vez. En el servidor nunca hay nada guardado.
  const [input, setInput] = useState(() => readChatViewState(currentUserId, chatId)?.draft ?? "");
  const [sendError, setSendError] = useState("");
  /** Fotos elegidas y aun sin mandar. Se vacia al enviar o al fallar. */
  const [fotos, setFotos] = useState<File[]>([]);
  /** Subiendo al bucket. Estado aparte de "enviando" porque es la parte lenta
   *  y la unica que conviene bloquear. */
  const [subiendo, setSubiendo] = useState(false);
  const [activeProduct, setActiveProduct] = useState<ProductoActivoChat>({ product: initialProduct, revision: productRevision });
  const [productSeed, setProductSeed] = useState({ product: initialProduct, revision: productRevision });
  if (productSeed.product !== initialProduct || productSeed.revision !== productRevision) {
    const next = { product: initialProduct, revision: productRevision };
    setProductSeed(next);
    setActiveProduct(previous => reconciliarProducto(previous, next));
  }
  const product = activeProduct.product;
  const applyProduct = useCallback((next: ProductoActivoChat) => setActiveProduct(prev => reconciliarProducto(prev, next)), []);
  /** Los cambios de producto que se cortaron. Cuál quedó solo lo dice una lectura que empezó después. */
  const cortesDeProducto = useRef(0);
  const [revisandoProducto, setRevisandoProducto] = useState(false);
  /** La revisión que se ve, para quien la pregunta después de una espera. */
  const revisionALaVista = useRef(activeProduct.revision);
  useEffect(() => { revisionALaVista.current = activeProduct.revision; }, [activeProduct.revision]);
  const [ventaAMedias, setSaleDraft] = useState<VentaAMedias | null>(null);
  const [selectorAbierto, setShowProductSelector] = useState(false);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [restoredHistory, setRestoredHistory] = useState<{ ids: string[]; cursor: OperationCursor | null } | null>(null);
  const [operationsAllowed, setOperationsAllowed] = useState(true);
  const router = useRouter();
  const operations = useChatOperations(chatId, [
    ...messages.filter(message => llevaTarjeta(message) || message.message_type === "venta_vencida").map(message => message.id),
    ...saleConfirmations.map(sale => sale.id),
  ], restoredHistory, operationsAllowed && !otraCuenta, () => router.refresh());
  /** Con el chat cerrado (un bloqueo, una cuenta oculta), la venta que todavía se puede cancelar. */
  const { porCancelar, chatCerrado } = operations;
  // En él ya no se propone otra: lo que estuviera a medias espera por si se vuelve a abrir.
  const saleDraft = chatCerrado ? null : ventaAMedias;
  const showProductSelector = selectorAbierto && !chatCerrado;
  const refreshOperationsRef = useRef<() => void>(() => {});
  const { refresh: refreshOperations } = operations;
  useEffect(() => { refreshOperationsRef.current = () => { void refreshOperations(); }; }, [refreshOperations]);
  // Pago al recibir (T-22). Con la bandera apagada solo se leen ordenes si el
  // chat ya tiene un aviso de pago (la tarjeta de una orden que existe se sigue
  // viendo); sin bandera ni avisos no se consulta nada, salvo en un chat que no
  // puede leer sus ventas (PagosSinVentas, abajo).
  const hayAvisoDePago = messages.some((message) => !!message.message_type && esAvisoDePago(message.message_type));
  const leerPagos = pagosHabilitado() || hayAvisoDePago;
  const pagos = usePagosDeOperaciones({ operaciones: operations.operations, userId: currentUserId, habilitado: leerPagos });
  const refrescarPagosRef = useRef<() => void>(() => {});
  const { refrescar: refrescarPagos } = pagos;
  useEffect(() => { refrescarPagosRef.current = refrescarPagos; }, [refrescarPagos]);
  /** Si quien compra puede pagar la venta con tarjeta al recibir; null mientras se le pregunta a la base. */
  const ofrecePago = (op: ChatOperation) => op.saleId && pagosHabilitado() && ventaCandidata(op, currentUserId)
    ? pagos.porVenta.get(op.saleId)?.puedeOfrecer ?? null : false;
  /** Lo que se devolvio de una venta, para que su tarjeta no la siga llamando «completada». */
  const reembolso = (op: ChatOperation) => reembolsoDe(op.saleId ? pagos.porVenta.get(op.saleId)?.orden : null);
  const [expandedOperations, setExpandedOperations] = useState<Set<string>>(new Set());
  const historyTriggerRef = useRef<HTMLButtonElement>(null);
  const historyOpenerRef = useRef<HTMLButtonElement | null>(null);
  const pendingOperation = chatCerrado ? undefined : operations.operations.find(op => op.status === "accepted" || op.status === "pending_confirmation");
  const hayVentaPorConfirmar = !!pendingOperation;
  /** No se mandó desde el formulario: la propuso la otra persona, o sale de aceptar su solicitud. */
  const esOtraVenta = !!pendingOperation && (pendingOperation.initiatedBy !== currentUserId || pendingOperation.source !== "manual");
  useEffect(() => { if (hayVentaPorConfirmar) olvidarVentasEnDuda(currentUserId, chatId, esOtraVenta); }, [hayVentaPorConfirmar, esOtraVenta, currentUserId, chatId]);
  /** Se propuso una venta: su tarjeta sale de volver a leer el chat. Si se cortó, esas lecturas se repiten solas. */
  const alProponer = (llego: boolean) => { operations.anotarCambio(llego); syncChatRef.current(); void operations.refresh(); };
  const toggleOperation = (id: string) => setExpandedOperations(previous => {
    const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next;
  });
  const eligibleProduct = productoElegible(product, [currentUserId, otherUser?.id ?? ""]);
  // La barra de arriba abre la publicacion; si ya no esta a la vista, solo se lee.
  const fichaDelProducto = eligibleProduct && product?.slug && product.categoria ? rutaDeFicha(product.categoria, product.slug) : null;
  const BarraDeProducto: ElementType = fichaDelProducto ? Link : "div";
  // Sin producto elegible y sin nada publicado por ninguno de los dos, no hay
  // venta posible: se ocultan "Confirmar Venta" y el selector, que solo
  // decian "Ningun participante tiene productos disponibles". Si no se pudo
  // saber (null) se muestran como antes. En un chat cerrado tampoco la hay.
  const hayQueVender = !chatCerrado && (eligibleProduct || hayProductosDisponibles !== false);
  const showSaleForm = !otraCuenta && salesStatus === "ready" && !!saleDraft && saleDraft.revision === activeProduct.revision && saleDraft.productId === product?.id && eligibleProduct;

  /** Abre el formulario con los datos de una venta que vencio; no manda nada. Devuelve por que no se pudo, o null. */
  async function volverAPedir(op: ChatOperation & { productId: string }): Promise<string | null> {
    if (salesStatus !== "ready") {
      if (salesStatus === "error") retrySalesRef.current();
      return "Todavía no cargan las confirmaciones de este chat. Intenta de nuevo en un momento.";
    }
    let { revision } = activeProduct;
    // La venta se registra sobre el producto activo del chat.
    if (product?.id !== op.productId) {
      const elegido = await elegirProducto({ chatId, productId: op.productId, expectedRevision: revision }).catch(() => null);
      const sinRespuesta = !elegido || ("error" in elegido && elegido.code === "UNAVAILABLE");
      operations.anotarCambio(!sinRespuesta);
      // Haya cambiado aqui o en el otro telefono, el siguiente toque va con el de ahora.
      syncChatRef.current();
      if (sinRespuesta) return NO_SE_ABRIO;
      if ("error" in elegido) return elegido.error;
      applyProduct(elegido.data);
      revision = elegido.data.revision;
    }
    setShowProductSelector(false);
    setShowHistoryModal(false);
    setSaleDraft({ productId: op.productId, revision, anterior: { id: op.id, total: op.price, cantidad: op.quantity, notas: op.notes } });
    return null;
  }

  /** Lo que hace «Volver a pedir confirmacion» en esa venta, o undefined donde no se ofrece. */
  function alVolverAPedir(op: ChatOperation): (() => Promise<string | null>) | undefined {
    const pago = op.saleId ? pagos.porVenta.get(op.saleId) : undefined;
    // Una venta con Pago al recibir no se vuelve a pedir. Mientras no se sepa si lo lleva, tampoco se ofrece.
    if (otraCuenta || chatCerrado || pago?.orden || (leerPagos && op.saleId && !pago)) return undefined;
    // Si el producto es otro, la base dice al elegirlo si sigue disponible.
    if (op.productId === product?.id && !eligibleProduct) return undefined;
    return sePuedeVolverAPedir(op, operations.operations) ? () => volverAPedir(op) : undefined;
  }

  function tarjetaDeVenta(operation: ChatOperation) {
    const key = operation.intentMessageId ?? operation.id;
    const sinConversacion = operation === porCancelar;
    const pago = operation.saleId ? pagos.porVenta.get(operation.saleId) : undefined;
    const rolPago = pago?.orden ? (pago.orden.buyer_id === currentUserId ? "comprador" : pago.orden.seller_id === currentUserId ? "vendedor" : null) : null;
    return <ChatOperationCard operation={operation} currentUserId={currentUserId}
      expanded={expandedOperations.has(key)} onToggle={() => toggleOperation(key)}
      busy={operations.isPending(operation)} disabled={sinConversacion ? !chatCerrado : !operations.ready} error={operations.errorFor(operation)}
      onBeforeProduct={saveView}
      onAction={async (action, proposal) => {
        const hecho = await operations.mutate(operation, action, proposal);
        refrescarPagos();
        return hecho;
      }}
      accionesDeVentaOcultas={!!pago?.orden}
      ofrecePago={!sinConversacion && ofrecePago(operation)} reembolso={reembolso(operation)}
      onVolverAPedir={alVolverAPedir(operation)}
      sinConversacion={sinConversacion}
      pago={pago?.orden && rolPago
        ? <OrdenPagoCard orden={pago.orden} reclamo={pago.reclamo} disputaDelBanco={pago.disputaDelBanco} rol={rolPago} chatId={chatId} userId={currentUserId} onCambio={refrescarPagos} />
        : pago?.puedeOfrecer && operation.saleId && !sinConversacion
          ? <BotonPagarAlRecibir saleId={operation.saleId} disabled={operations.isPending(operation) || !operations.ready} onCambio={refrescarPagos} />
          : undefined} />;
  }
  const messagesEndRef = useRef<HTMLDivElement>(null);
  // A5.1: refs for the load-older flow.
  // scrollContainerRef -- the overflow-y-auto wrapper around the message
  //   list, owns the scroll position we must preserve across prepend.
  // topSentinelRef -- a 1px div at the very top of the message list;
  //   when the IntersectionObserver reports it visible, we snapshot the
  //   scroll position and fire loadMore.
  // pendingScrollSnapshotRef -- holds the {scrollHeight, scrollTop}
  //   captured BEFORE awaiting loadMore; consumed by useLayoutEffect on
  //   messages.length to restore the visual position after prepend.
  // lastMessageIdRef -- the id of the LAST message currently rendered.
  //   Used to discriminate "new message at bottom" (auto-scroll) from
  //   "older messages prepended at top" (do NOT auto-scroll).
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  // El composer flota sobre la lista (spec Liquid Glass, «iOS 26 Flotante»):
  // se mide para que el final de la lista deje su hueco. Si la lista estaba
  // abajo del todo y el composer crece (llega la tira de fotos, o un renglon
  // mas), se sigue abajo, o la ultima burbuja quedaria escondida detras. El
  // hueco se cambia aqui mismo y no con estado: al abrir el chat con texto a
  // medias, la bajada al final sale antes que otro repintado y se quedaria corta.
  const composerRef = useRef<HTMLDivElement>(null);
  const campoRef = useRef<HTMLTextAreaElement>(null);
  const medirComposer = useCallback(() => {
    const lista = scrollContainerRef.current;
    const hueco = messagesEndRef.current;
    if (!composerRef.current || !lista || !hueco) return;
    const abajo = enLoUltimo(lista);
    const alto = `${Math.ceil(composerRef.current.getBoundingClientRect().height)}px`;
    hueco.style.height = alto;
    // Lo que se trae a la vista (un error, el campo que recibe el cursor) queda encima de la caja, no debajo.
    lista.style.scrollPaddingBottom = alto;
    if (abajo) lista.scrollTop = lista.scrollHeight;
  }, []);
  useEffect(() => {
    // Al girar el telefono el mismo texto ocupa otros renglones.
    const alCambiarAncho = () => ajustarAlto(campoRef.current);
    window.addEventListener("resize", alCambiarAncho);
    const observador = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(medirComposer);
    if (composerRef.current) observador?.observe(composerRef.current);
    return () => {
      window.removeEventListener("resize", alCambiarAncho);
      observador?.disconnect();
    };
  }, [medirComposer]);
  const borradorRef = useRef(input);
  useLayoutEffect(() => {
    borradorRef.current = input;
    ajustarAlto(campoRef.current);
    medirComposer();
  }, [input, medirComposer]);
  // En la limpieza de layout: corre antes del efecto de abajo, tambien si el chat que sigue es este mismo
  // que se rehace. Ahi el estado inicial llego antes de que esto se guardara, y lo repone ese efecto.
  useLayoutEffect(() => () => saveChatDraft(currentUserId, chatId, borradorRef.current), [currentUserId, chatId]);
  // Las tarjetas de venta y de pago cargan despues que los mensajes: la lista sigue en lo ultimo mientras crecen.
  const contenidoRef = useRef<HTMLDivElement>(null);
  const { alMover, alTocar, sigue, seguir, seguirSiNoLee, quedarse } = useSeguirLoUltimo({
    listaRef: scrollContainerRef, contenidoRef, mensajes: messages.length,
    dondeSeQuedo: () => readChatViewState(currentUserId, chatId)?.view?.scrollTop,
  });
  /** Le escribieron mientras leia mas arriba: se le avisa sin moverle la pantalla, y aun no cuenta como leido. */
  const [nuevoAbajo, setNuevoAbajo] = useState(false);
  const ultimoRecibido = messages.findLast((message) => message.autor_id !== currentUserId)?.id ?? "";
  const [leidoHasta, setLeidoHasta] = useState(ultimoRecibido);
  if (!nuevoAbajo && leidoHasta !== ultimoRecibido) setLeidoHasta(ultimoRecibido);
  useVisibleChatRead(chatId, currentUserId, leidoHasta, cuenta?.leer);
  const bajarAlNuevo = () => {
    setNuevoAbajo(false);
    seguir();
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };
  const messagesRef = useRef(messages);
  const restoredViewRef = useRef(false);
  const saveView = () => saveChatViewState(currentUserId, chatId, {
    draft: input,
    view: {
      expanded: [...expandedOperations], scrollTop: scrollContainerRef.current?.scrollTop ?? 0,
      historyOpen: showHistoryModal,
      history: { ids: operations.history.map(op => op.intentMessageId ?? op.id), cursor: operations.nextCursor },
    },
  });
  useLayoutEffect(() => {
    const saved = readChatViewState(currentUserId, chatId);
    // Se lee aqui y no en el estado inicial: tras una recarga, el HTML del servidor trae la caja vacia.
    const escrito = recuperarEscrito(currentUserId, chatId, (globo) => messagesRef.current.some((m) => esElEnvio(m, globo)));
    // Lo que se alcanza a teclear antes de que la pagina responda queda en el campo y no en el estado.
    const enElCampo = campoRef.current?.value ?? "";
    const tecleado = enElCampo === borradorRef.current ? "" : enElCampo;
    if (!saved && !escrito && !tecleado) return;
    const view = saved?.view;
    restoredViewRef.current = !!view;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      forgetChatViewState(currentUserId, chatId);
      setInput(juntarConLaCaja(escrito || (saved?.draft ?? ""), tecleado));
      if (!view) return;
      setExpandedOperations(new Set(view.expanded)); setShowHistoryModal(view.historyOpen);
      setRestoredHistory(view.history);
    });
    return () => { active = false; };
  }, [currentUserId, chatId]);
  const guardadoRef = useRef(input);
  useLayoutEffect(() => {
    if (guardadoRef.current === input) return;
    guardadoRef.current = input;
    guardarLoEscrito(currentUserId, chatId, input);
  }, [input, currentUserId, chatId]);
  const topSentinelRef = useRef<HTMLDivElement>(null);
  const pendingScrollSnapshotRef = useRef<{ height: number; top: number } | null>(null);
  const lastMessageIdRef = useRef<string | null>(null);
  // CODEX H1 fix: isPrependingRef discriminates the source of a
  // messages.length increment for the useLayoutEffect below.
  //   true  -> the change came from cursor load-older (prepend path);
  //            apply the scroll-position adjustment from the snapshot.
  //   false -> the change came from a Realtime INSERT / optimistic send
  //            (append path); skip the adjustment, let auto-scroll-to-
  //            bottom take over.
  // Without this, a Realtime INSERT arriving WHILE a loadOlder is
  // in-flight would change messages.length first, the useLayoutEffect
  // would consume the snapshot meant for the (still-pending) prepend,
  // and once the prepend resolves a second useLayoutEffect run would
  // find no snapshot and skip the adjustment -- the user would see a
  // jump. The flag is set synchronously around loadOlder() so it is
  // open exactly across the window where the prepend commits.
  const isPrependingRef = useRef(false);
  // createClient() devuelve el singleton del navegador; otra cuenta trae el suyo.
  const clienteDeLaCuenta = cuenta?.supabase;
  const supabase = useMemo(() => clienteDeLaCuenta ?? createClient(), [clienteDeLaCuenta]);
  // Las respuestas rapidas son de la cuenta que escribe en este chat, no de la activa.
  const respuestas = useRespuestasRapidas({ supabase, userId: currentUserId, caja: input, escribir: setInput, cajaRef: campoRef });
  const haySugeridas = respuestas.sugeridas.length > 0;
  // Las etiquetas y el recordatorio son de quien vende en este chat.
  const clienteId = isBuyer || !FICHAS_DE_CLIENTE_ACTIVAS ? null : otherUser?.id ?? null;
  const ficha = useFichaDeCliente({ supabase, userId: currentUserId, clienteId });

  const deletedAtRef = useRef(deletedAt);
  const recoveredCursorRef = useRef<Cursor | null>(ultimoConfirmado(initialMessages));
  const incompleteRef = useRef<Intervalo | null>(null);
  const inFlightSendsRef = useRef(new Set<string>());
  const syncChatRef = useRef<() => void>(() => {});
  const retryRecoveryRef = useRef<() => void>(() => {});
  const retrySalesRef = useRef<() => void>(() => {});
  const preserveRecoveryScrollRef = useRef(false);
  const recoveryAnchorRef = useRef<{ id: string; top: number } | null>(null);
  // SSR ya entrego una lectura autorizada. La primera conciliacion es silenciosa.
  const [recovery, setRecovery] = useState<"recovering" | "pending" | "more" | "synced" | "denied">("synced");
  const [liveConnection, setLiveConnection] = useState<"connecting" | "connected" | "pending">("connecting");
  useLayoutEffect(() => {
    // Un «No se envió» que se cambio por su mensaje si habia salido: que no vuelva a la caja.
    for (const { id, envio } of messages.length > 0 ? messagesRef.current : []) {
      if (envio?.fallo && !messages.some((m) => m.id === id)) terminarEnvio(currentUserId, chatId, id, true);
    }
    messagesRef.current = messages;
  }, [messages, currentUserId, chatId]);

  /** Las llamadas de envio que aun no contestan, tambien las que ya pasaron el tope. */
  const enCaminoRef = useRef(new Set<Promise<unknown>>());
  const mandadosRef = useRef(0);
  /** Que envio guardo cada mensaje: uno guardado no prueba que saliera otro igual. */
  const guardadosRef = useRef(new Map<string, string>());

  /** El globo pasa a ser el mensaje guardado. */
  function confirmar(tempId: string, id: string) {
    terminarEnvio(currentUserId, chatId, tempId, true);
    setMessages((prev) => {
      const globo = prev.find((m) => m.id === tempId);
      const guardado = prev.find((m) => m.id === id);
      if (!globo) return prev;
      if (!guardado) return prev.map((m) => (m === globo ? { ...m, id, envio: undefined } : m));
      // El tiempo real lo trajo antes y ya quito un globo igual: este es el que falta.
      if (globo.envio?.fallo && esElEnvio(guardado, globo)) return prev;
      return prev.filter((m) => m !== globo);
    });
  }

  function mandar({ id: tempId, texto, attachments, envio }: Message) {
    mandadosRef.current++;
    const llamada = sinLanzar(
      acciones.enviar(chatId, texto, leerAdjuntos(attachments), envio?.inquiryProduct ?? null, envio?.replyMessageId ?? null),
      SIN_CONFIRMAR,
    ).then((resultado) => {
      const id = idGuardado(resultado);
      if (id) guardadosRef.current.set(id, tempId);
      // Contesto despues del tope, con el globo ya en «No se envió».
      if (id && !inFlightSendsRef.current.has(tempId)) confirmar(tempId, id);
      return resultado;
    });
    const contesto = () => { enCaminoRef.current.delete(llamada); };
    enCaminoRef.current.add(llamada);
    void llamada.then(contesto, contesto);
    return llamada;
  }

  /** El id con el que ya quedo guardado lo que se mando con este globo, si salio. */
  async function buscarGuardado(globo: Message): Promise<string | null> {
    const seVe = (id: string) => messagesRef.current.some((m) => m.id === id);
    const [confirmado] = [...guardadosRef.current].find(([id, tempId]) => tempId === globo.id && !seVe(id)) ?? [];
    if (confirmado) return confirmado;
    const { data, error } = await ultimosMensajesPropios(supabase, chatId, currentUserId);
    if (error) throw new Error(SIN_CONFIRMAR);
    const suyo = data.findLast((m) => !seVe(m.id) && !guardadosRef.current.has(m.id) && esElEnvio(m, globo));
    if (suyo) guardadosRef.current.set(suyo.id, globo.id);
    return suyo?.id ?? null;
  }

  /**
   * Manda otra vez un globo que fallo, solo despues de comprobar que no estaba
   * guardado. Antes espera a lo que siga en camino (el tope no cancela nada) y,
   * si mientras tanto se mando algo mas, vuelve a comprobar.
   */
  async function reintentar(globo: Message, sigue: () => boolean) {
    for (;;) {
      const mandados = mandadosRef.current;
      await Promise.allSettled([...enCaminoRef.current]);
      const id = await buscarGuardado(globo);
      if (id) return { data: { id } };
      if (!sigue()) throw new Error(SIN_CONFIRMAR);
      if (mandados === mandadosRef.current) return mandar(globo);
    }
  }

  function ponerFallo(tempId: string, fallo: Envio["fallo"]) {
    setMessages((prev) => prev.map((m) => (m.id === tempId && m.envio ? { ...m, envio: { ...m.envio, fallo } } : m)));
  }

  const nombreDelOtro = cleanDisplayName(publicProfileName(otherUser));
  // Los globos sin enviar se van con la pantalla (su texto vuelve a la caja la proxima vez):
  // al salir se dice a quien no le llego. Uno que falle ya fuera, tambien.
  const montadoRef = useRef(true);
  const despedidaRef = useRef<(sinEnviar: Array<{ attachments: unknown; fallo: Envio["fallo"] }>) => void>(() => {});
  useLayoutEffect(() => {
    despedidaRef.current = (sinEnviar) => {
      if (sinEnviar.length === 0) return;
      const rechazados = sinEnviar.filter((m) => m.fallo?.motivo);
      toast.error(rechazados.length > 0
        ? `No se envió tu mensaje a ${nombreDelOtro}.`
        : `No sabemos si le llegó tu mensaje a ${nombreDelOtro}. Míralo en el chat.`, { id: `sin-enviar-${chatId}`, duration: 10_000 });
      // Sus fotos ya no las va a usar nadie. Sin motivo del servidor el mensaje
      // pudo salir, y se quedaria sin ellas.
      const fotosSueltas = rechazados.flatMap((m) => leerAdjuntos(m.attachments).map((a) => a.path));
      if (fotosSueltas.length > 0) void supabase.storage.from(CHAT_BUCKET).remove(fotosSueltas).catch(() => {});
    };
  });
  useEffect(() => {
    montadoRef.current = true;
    return () => {
      montadoRef.current = false;
      despedidaRef.current(messagesRef.current.flatMap((m) => (m.envio?.fallo ? [{ attachments: m.attachments, fallo: m.envio.fallo }] : [])));
    };
  }, []);

  const sendMutation = useOptimisticMutation(
    ({ globo, otraVez }: { globo: Message; otraVez: boolean }) => {
      let sigue = true;
      return sinLanzar(
        conTope<unknown>(otraVez ? reintentar(globo, () => sigue) : mandar(globo)).finally(() => { sigue = false; }),
        SIN_CONFIRMAR,
      );
    },
    {
      onMutate: ({ globo, otraVez }) => {
        inFlightSendsRef.current.add(globo.id);
        apuntarEnvio(currentUserId, chatId, globo);
        // A5.1: appendLive does NOT consume the cursor (correct: this is
        // a NEW message arriving at the bottom, not an older-page item).
        if (otraVez) ponerFallo(globo.id, null);
        else appendMessage(globo);
      },
      onSuccess: (result, { globo }) => {
        inFlightSendsRef.current.delete(globo.id);
        syncChatRef.current();
        // Replace the temp id with the server-generated UUID. When the
        // realtime INSERT echo arrives next, it matches by id and is not
        // duplicated.
        const realId = idGuardado(result);
        if (!realId) return;
        const replyMessageId = globo.envio?.replyMessageId;
        if (replyMessageId) setReplyTo(current => current?.id === replyMessageId ? null : current);
        confirmar(globo.id, realId);
      },
      onError: (err, { globo }) => {
        inFlightSendsRef.current.delete(globo.id);
        terminarEnvio(currentUserId, chatId, globo.id, false);
        const fallo = { motivo: motivoDelRechazo(err) };
        // El globo se queda donde estaba, con sus fotos ya subidas, para reintentar.
        if (montadoRef.current) ponerFallo(globo.id, fallo);
        else despedidaRef.current([{ attachments: globo.attachments, fallo }]);
        retryRecoveryRef.current();
      },
      // Chat must allow consecutive sends without blocking the second one
      // while the first is still in flight; idempotent-toggle pattern of
      // the default mode would swallow the second message.
      allowConcurrent: true,
    },
  );


  // Un canal por montaje y generacion; las referencias no reconstruyen el canal.
  useEffect(() => {
    let disposed = false;
    let authorized = true;
    const access = { allowed: true };
    chatAccessRef.current = access;
    const controller = canalesGestionados(supabase);
    // Una escritura sana tambien necesita reconciliar, pero no abre un incidente
    // de conexion. La revision evita que una lectura anterior cierre una
    // recuperacion solicitada mientras esa lectura estaba en vuelo.
    let needsRecovery = false;
    let recoveryRevision = 0;
    let abriendo = true;
    const pending = () => {
      if (!disposed && authorized) {
        needsRecovery = true;
        recoveryRevision++;
        setRecovery("pending");
      }
    };
    let recover = () => {};
    const connection = recuperacionConexion({
      reconectar: () => controller.reintentar(`chat:${chatId}`),
      recuperar: () => recover(),
      pendiente: pending,
      disponible: () => !disposed && authorized && navigator.onLine && document.visibilityState !== "hidden",
      conexion: (status) => { if (!disposed && authorized) setLiveConnection(previous => status === "connecting" && previous === "pending" ? previous : status); },
    });
    retryRecoveryRef.current = () => {
      if (disposed || !authorized) return;
      if (!navigator.onLine || document.visibilityState === "hidden") return;
      needsRecovery = true;
      recoveryRevision++;
      if (!disposed) setRecovery("recovering");
      connection.reintentar();
    };
    // Los HTTP sobreviven a una sustitucion del canal, pero nunca al montaje
    // ni a su identidad. Solo los eventos WS usan la generacion de su canal.
      const changedMessages = new Map<string, Message>();
      const changedSales = new Map<string, Omit<SaleConfirmation, "products_services"> | null>();
      // Con señal debil no llega ningun «online», y los tres intentos cortos de `connection` se acaban en segundos.
      const reintentoDeVentas = reintentoSolo(() => retrySalesRef.current());
      const reintentoDeMensajes = reintentoSolo(() => syncChatRef.current());
      const refreshSales = refrescoCoalescido(async () => {
        if (disposed || !authorized) return;
        reintentoDeVentas.parar();
        setRetryingSales(true);
        changedSales.clear();
        const snapshot = await recuperarVentasChat(supabase, chatId)
          .finally(() => { if (!disposed) setRetryingSales(false); });
        if (disposed || !authorized) return;
        refreshOperationsRef.current();
        // Con la venta se lee su pago: crear la orden la cambia, pero no de estado. Un
        // reclamo o un reembolso no la tocan: llegan con un aviso `pago_*` o al volver aqui.
        refrescarPagosRef.current();
        const salesChanges = new Map(changedSales);
        applySalesSnapshot(() => {
          const sales = new Map(snapshot.map((sc) => [sc.id, sc as SaleConfirmation]));
          for (const [id, sc] of salesChanges) {
            if (!sc || !["pending_confirmation", "completed"].includes(sc.status)) sales.delete(id);
            else sales.set(id, { ...sales.get(id), ...sc, products_services: sales.get(id)?.products_services ?? null });
          }
          return [...sales.values()].sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? "") || b.id.localeCompare(a.id)).slice(0, 5);
        });
        reintentoDeVentas.exito();
      }, () => {
        if (disposed || !authorized) return;
        salesFailed();
        reintentoDeVentas.fallo();
      });
      retrySalesRef.current = () => refreshSales.solicitar();
      const refresh = refrescoCoalescido(async () => {
        if (disposed || !authorized || !navigator.onLine || document.visibilityState === "hidden") return;
        reintentoDeMensajes.parar();
        const revision = recoveryRevision;
        const cortes = cortesDeProducto.current;
        if (needsRecovery) setRecovery("recovering");
        changedMessages.clear();
        const result = await reconciliarChat(supabase, {
          chatId, userId: currentUserId, deletedAt,
          loadedIds: messagesRef.current.map((m) => m.id),
          cursor: recoveredCursorRef.current, intervalo: incompleteRef.current,
        });
        if (disposed) return;
        if (result.denied) {
          setOperationsAllowed(false);
          setShowHistoryModal(false);
          authorized = false;
          access.allowed = false;
          connection.cancelar();
          refreshSales.cancelar();
          reintentoDeVentas.parar();
          setMessages([]);
          setSaleConfirmations([]);
          salesFailed();
          setRecovery("denied");
          router.refresh();
          return;
        }
        const sending = inFlightSendsRef.current.size > 0;
        deletedAtRef.current = result.deletedAt;
        // No se emparejan textos de una instantanea con temporales. El resultado
        // real del envio decide su UUID; otra vuelta recoge los otros dispositivos.
        const recovered = result.messages.filter((m) => !sending || m.autor_id !== currentUserId);
        const changed = new Map([...changedMessages].filter(([, m]) => !sending || m.autor_id !== currentUserId));
        // La primera lectura es parte de abrir: si trae algo nuevo, se baja a verlo.
        preserveRecoveryScrollRef.current = !abriendo || !sigue();
        abriendo = false;
        const container = scrollContainerRef.current;
        const anchor = container && [...container.querySelectorAll<HTMLElement>("[data-message-id]")]
          .find((node) => node.getBoundingClientRect().bottom >= container.getBoundingClientRect().top);
        recoveryAnchorRef.current = anchor ? { id: anchor.dataset.messageId!, top: anchor.getBoundingClientRect().top } : null;
        setMessages((prev) => sinLosQueSiSalieron(prev, fusionarMensajes(prev, recovered, changed, result.deletedAt)));
        refreshSales.solicitar();
        if (!sending) {
          recoveredCursorRef.current = result.cursor;
          incompleteRef.current = result.intervalo;
        }
        applyProduct(result.activeProduct);
        if (cortes === cortesDeProducto.current) setRevisandoProducto(false);
        connection.confirmada();
        reintentoDeMensajes.exito();
        if (revision !== recoveryRevision) return;
        if (result.intervalo) needsRecovery = true;
        if (needsRecovery) setRecovery(sending ? "pending" : result.intervalo ? "more" : "synced");
        // Un envio sin UUID final retiene el cursor, sin convertir una
        // sincronizacion rutinaria en un aviso de conexion pendiente.
        if (!sending && !result.intervalo) needsRecovery = false;
      }, () => {
        if (disposed || !authorized) return;
        connection.falloConsulta();
        reintentoDeMensajes.fallo();
      });
      syncChatRef.current = () => { if (!disposed && authorized) refresh.solicitar(); };
      recover = () => {
        if (disposed || !authorized) return;
        refresh.solicitar();
      };
    const unregister = controller.registrar(`chat:${chatId}`, ({ vigente }) => {
      connection.esperando();
      return supabase.channel(`chat:${chatId}`)
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "chats", filter: `id=eq.${chatId}` }, () => {
          if (vigente() && authorized) refresh.solicitar();
        })
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: `chat_id=eq.${chatId}` }, (payload) => {
          if (!vigente() || !authorized) return;
          const message = payload.new as Message;
          if (message.message_type && message.message_type !== "user_text") refreshOperationsRef.current();
          if (message.message_type && (esAvisoDePago(message.message_type) || message.message_type === "sale_confirmed")) refrescarPagosRef.current();
          changedMessages.set(message.id, message);
          if (message.autor_id === currentUserId && inFlightSendsRef.current.size > 0) return;
          seguirSiNoLee();
          if (!sigue() && message.autor_id !== currentUserId) setNuevoAbajo(true);
          setMessages((prev) => sinLosQueSiSalieron(prev, fusionarMensajes(prev, [message], new Map(), deletedAtRef.current)));
        })
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "messages", filter: `chat_id=eq.${chatId}` }, (payload) => {
          if (!vigente() || !authorized) return;
          const message = payload.new as Message;
          if (message.message_type && message.message_type !== "user_text") refreshOperationsRef.current();
          changedMessages.set(message.id, message);
          setMessages((prev) => prev.map((m) => m.id === message.id ? message : m));
        })
        .on("postgres_changes", { event: "*", schema: "public", table: "sale_confirmations", filter: `chat_id=eq.${chatId}` }, (payload) => {
          if (!vigente() || !authorized) return;
          if (payload.eventType !== "DELETE") {
            const sale = payload.new as Omit<SaleConfirmation, "products_services">;
            changedSales.set(sale.id, sale);
            setSaleConfirmations((prev) => ["pending_confirmation", "completed"].includes(sale.status)
              ? prev.map((sc) => sc.id === sale.id ? { ...sc, ...sale } : sc)
              : prev.filter((sc) => sc.id !== sale.id));
          }
          if (payload.eventType === "DELETE") {
            const id = (payload.old as { id?: string }).id;
            if (id) {
              changedSales.set(id, null);
              setSaleConfirmations(prev => prev.filter(sale => sale.id !== id));
            }
          }
          refreshSales.solicitar();
        })
        .subscribe((status) => {
          if (!vigente() || !authorized) return;
          connection.estado(status);
        });
    }, () => connection.pausar());
    refresh.solicitar();
    const resume = () => { if (document.visibilityState !== "hidden") connection.reintentar(); };
    const offline = () => { connection.pausar(); controller.reintentar(`chat:${chatId}`); };
    window.addEventListener("online", resume);
    window.addEventListener("focus", resume);
    window.addEventListener("offline", offline);
    document.addEventListener("visibilitychange", resume);
    return () => {
      disposed = true;
      access.allowed = false;
      connection.cancelar();
      window.removeEventListener("online", resume);
      window.removeEventListener("focus", resume);
      window.removeEventListener("offline", offline);
      document.removeEventListener("visibilitychange", resume);
      syncChatRef.current = () => {};
      retryRecoveryRef.current = () => {};
      retrySalesRef.current = () => {};
      refresh.cancelar();
      refreshSales.cancelar();
      reintentoDeMensajes.parar();
      reintentoDeVentas.parar();
      unregister();
    };
  }, [chatId, currentUserId, deletedAt, supabase, router, setMessages, setSaleConfirmations, applySalesSnapshot, salesFailed, applyProduct, sigue, seguirSiNoLee]);

  // Lo que la reconciliacion ponga arriba no mueve lo que se esta leyendo. Se gasta con esa misma lectura,
  // traiga mensajes o no: guardado para la siguiente, mediria contra una pantalla que ya cambio.
  useLayoutEffect(() => {
    const anchor = recoveryAnchorRef.current;
    recoveryAnchorRef.current = null;
    const container = scrollContainerRef.current;
    if (!anchor || !container) return;
    const node = [...container.querySelectorAll<HTMLElement>("[data-message-id]")].find((item) => item.dataset.messageId === anchor.id);
    const corrido = node ? node.getBoundingClientRect().top - anchor.top : 0;
    if (corrido !== 0) container.scrollTop += corrido;
  }, [messages]);

  // A5.1: scroll preservation on prepend. Runs synchronously BEFORE
  // paint (useLayoutEffect, NOT useEffect) so the user does NOT see a
  // one-frame jump when older messages prepend.
  //
  // CODEX H1 fix: gate on isPrependingRef. Without the gate, a Realtime
  // INSERT arriving during an in-flight loadOlder would increment
  // messages.length first, consume the snapshot (calculating a delta
  // against the wrong scrollHeight), and corrupt the subsequent prepend
  // commit. With the gate, the snapshot is consumed ONLY when the change
  // is a prepend, never when it is a bottom append.
  useLayoutEffect(() => {
    if (!isPrependingRef.current) return;
    isPrependingRef.current = false;
    const snap = pendingScrollSnapshotRef.current;
    pendingScrollSnapshotRef.current = null;
    if (!snap) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    const delta = container.scrollHeight - snap.height;
    container.scrollTop = snap.top + delta;
  }, [messages.length]);

  // A5.1: gated auto-scroll-to-bottom. Only fires when the LAST message
  // id changed (a NEW message arrived at the bottom: Realtime INSERT,
  // optimistic send, temp->real swap). Prepends do not change the last
  // id, so the user's reading position is preserved by the
  // useLayoutEffect above without a smooth-scroll override here.
  useEffect(() => {
    const ultimo = messages[messages.length - 1];
    // Al fallar, el globo crece: cuenta como nuevo para que «Reintentar» no quede tras el composer.
    const lastId = ultimo ? `${ultimo.id}${ultimo.envio?.fallo ? ":fallo" : ""}` : null;
    if (restoredViewRef.current) { restoredViewRef.current = false; lastMessageIdRef.current = lastId; return; }
    if (lastId === lastMessageIdRef.current) {
      preserveRecoveryScrollRef.current = false;
      return;
    }
    lastMessageIdRef.current = lastId;
    if (preserveRecoveryScrollRef.current) {
      preserveRecoveryScrollRef.current = false;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- hasta aqui no se sabe si lo que llego quedo fuera de la vista
      if (quedarse() && ultimo && ultimo.autor_id !== currentUserId) setNuevoAbajo(true);
      return;
    }
    // Quien subio a leer se queda donde esta, salvo que el nuevo sea el que acaba de mandar.
    if (!sigue() && !(ultimo?.envio && !ultimo.envio.fallo)) return;
    seguir();
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, currentUserId, quedarse, seguir, sigue]);

  // CODEX ts-M1 + H1 fix: ref-mirror of isLoadingOlder so the
  // IntersectionObserver callback can read the latest value without
  // forcing the effect (and the observer) to re-arm on every toggle.
  // Declared BEFORE the observer effect so the closure capture is
  // legal under TypeScript's temporal-dead-zone semantics for const.
  const isLoadingOlderRef = useRef(false);
  useEffect(() => {
    isLoadingOlderRef.current = isLoadingOlder;
  }, [isLoadingOlder]);

  // A5.1: IntersectionObserver on the top sentinel triggers loadOlder.
  // CRITICAL: snapshot {scrollHeight, scrollTop} BEFORE awaiting the
  // action and flip isPrependingRef = true so the useLayoutEffect above
  // can compute the correct delta and discriminate this commit from a
  // Realtime INSERT append.
  //
  // CODEX ts-M1 fix: isLoadingOlder is read from the ref above, NOT a
  // dep of the effect. Previously the effect re-armed on every load
  // start/finish, and if the sentinel was still visible at the moment
  // of re-arm, the new observer fired immediately. The hook's
  // inFlightRef collapsed the duplicate loadMore, but the snapshot was
  // still being written each time. With isLoadingOlder out of the deps
  // the observer is set up once per hasOlder transition and the
  // inflight check runs only inside the callback against the latest
  // ref value.
  useEffect(() => {
    if (!hasOlder) return;
    const sentinel = topSentinelRef.current;
    const container = scrollContainerRef.current;
    if (!sentinel || !container) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry?.isIntersecting) return;
        if (isLoadingOlderRef.current) return;
        // CODEX H1 fix: set the prepend flag SYNCHRONOUSLY around the
        // loadOlder call so the useLayoutEffect can distinguish this
        // commit from a concurrent Realtime INSERT append.
        isPrependingRef.current = true;
        pendingScrollSnapshotRef.current = {
          height: container.scrollHeight,
          top: container.scrollTop,
        };
        void loadOlder().catch(() => {
          // Reset the flag if loadOlder rejects so a subsequent
          // unrelated append does not consume the stale snapshot.
          isPrependingRef.current = false;
          pendingScrollSnapshotRef.current = null;
        });
      },
      { root: container, threshold: 0.1 },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasOlder, loadOlder]);

  // Todas las rutas visibles, firmadas de una sola vez. El hook compara por
  // contenido para no pedir firmas nuevas en cada repintado.
  const rutasVisibles = useMemo(
    () => messages.flatMap((m) => leerAdjuntos(m.attachments).map((a) => a.path)),
    [messages],
  );
  const firmas = useFirmasAdjuntos(supabase, rutasVisibles);

  function elegirFotos(nuevas: File[]) {
    const { fotos: siguientes, aviso } = admitirFotos(fotos, nuevas);
    setFotos(siguientes);
    setSendError(aviso);
  }

  /** Con raton o trackpad, Enter manda y Mayus+Enter baja de renglon; en el telefono solo manda el boton. */
  function alTeclear(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    // Primero la lista de «/»: el Enter que pone una respuesta no la manda.
    respuestas.alTeclear(e);
    if (e.defaultPrevented) return;
    // 229: el Enter con que Safari cierra la composicion ya no trae isComposing.
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (!window.matchMedia("(pointer: fine)").matches) return;
    e.preventDefault();
    // Con la tecla sostenida, la primera pulsacion pone una respuesta rapida y la repeticion la mandaria sin leerla.
    if (e.repeat) return;
    // Por el boton, como hace el navegador con un campo de un renglon: respeta si
    // esta apagado y cuenta igual en las medidas de uso.
    e.currentTarget.form?.querySelector<HTMLButtonElement>("[type=submit]")?.click();
  }

  function handleSend(e: React.FormEvent) {
    e.preventDefault();
    if (recovery === "denied") return;
    if (subiendo) return;
    // Una foto sola ya es un mensaje. El texto deja de ser obligatorio.
    if (!input.trim() && fotos.length === 0) return;

    void hapticMedium();
    const text = input.trim();
    // Snapshot before upload/queue work; another navigation must not relabel it.
    const inquiryProductId = inquiryProduct?.id ?? null;
    const replyMessageId = replyTo?.id ?? null;
    const porSubir = fotos;
    // Si ya iba a la publicacion, lo guardado lleva este texto: no debe volver.
    forgetChatViewState(currentUserId, chatId);
    setInput("");
    setFotos([]);
    setSendError("");

    // Unique temp id per send so rapid consecutive optimistic messages
    // do not collide. Math.random suffix guards against same-millisecond
    // multiple sends from a fast user.
    const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const globoCon = (attachments: ChatAttachment[]): Message => ({
      id: tempId,
      chat_id: chatId,
      autor_id: currentUserId,
      texto: text,
      // El optimista lleva ya los adjuntos: si aqui fuera [], la foto
      // desapareceria un instante y reapareceria al llegar el eco de
      // realtime, que es justo el parpadeo que el optimista existe para
      // evitar.
      attachments,
      created_at: new Date().toISOString(),
      leido_por_comprador: isBuyer,
      leido_por_vendedor: !isBuyer,
      envio: { desde: recoveredCursorRef.current, inquiryProduct: inquiryProductId, replyMessageId, fallo: null },
    });
    const mandarCon = (attachments: ChatAttachment[]) => sendMutation.mutate({ otraVez: false, globo: globoCon(attachments) });

    if (porSubir.length === 0) {
      void mandarCon([]);
      return;
    }

    // Con fotos, la subida va ANTES del optimista. Pintar el mensaje y subir
    // despues obligaria a deshacerlo en pantalla si la subida falla, y eso es
    // peor que esperar: el mensaje ya publicado con la foto sin llegar.
    void (async () => {
      // Subirlas tarda: si la pagina se recarga a la mitad, vuelve el texto.
      apuntarEnvio(currentUserId, chatId, globoCon([]));
      setSubiendo(true);
      try {
        await mandarCon(await subirAdjuntos(supabase, chatId, currentUserId, porSubir));
      } catch (error) {
        terminarEnvio(currentUserId, chatId, tempId, montadoRef.current);
        if (!montadoRef.current) return despedidaRef.current([{ attachments: [], fallo: { motivo: AVISO_FOTOS } }]);
        // Vuelven el texto y las fotos para que reintentar sea un toque y no
        // volver a buscarlas en la galeria. Si ya se escribia otra cosa, detras.
        setFotos((elegidas) => admitirFotos(porSubir, elegidas).fotos);
        setInput((escrito) => [text, escrito].filter(Boolean).join(" "));
        // Con otra cuenta, el texto del fallo puede ser el del llavero (Storage
        // lo copia del rechazo de su token): ahi solo el aviso.
        setSendError(!cuenta && error instanceof Error && error.message
          ? `${AVISO_FOTOS}: ${error.message}`
          : AVISO_FOTOS);
      } finally {
        setSubiendo(false);
      }
    })();
  }

  const { verificada } = leerConfianza(otherUser);
  // El nombre del enlace tapa lo que lleva dentro: el sello se dice aqui.
  const etiquetaDelPerfil = publicProfileName(otherUser)
    ? `Ver perfil ${verificada ? "verificado " : ""}de ${nombreDelOtro}`
    : "Perfil de usuario";
  // El avatar, el nombre y el producto del encabezado. Con la cuenta activa son
  // el enlace al perfil; en el chat de otra cuenta, un boton que pide cambiar.
  const contacto = (
    <>
      <UserAvatar src={otherUser?.foto} name={nombreDelOtro} size="sm" />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1 text-sm font-semibold text-[color:var(--fg)]">
          <span className="truncate">{nombreDelOtro}</span>
          {verificada && <SelloVerificado className="h-3.5 w-3.5" nombre={null} />}
        </p>
        {product && (
          <p className="truncate text-xs text-[color:var(--fg-muted)]">
            {product.titulo}
          </p>
        )}
      </div>
    </>
  );

  return (
    <div {...atributosDeNavegacion(medirNavegacion ?? true, readinessToken)} className="flex flex-col h-full min-h-0">
      {/* Header, «iOS 26 Flotante» (spec Liquid Glass, elemento 9): regreso
          redondo, capsula con contacto y producto, y Confirmar venta compacto,
          en vidrio de glisse. Va sobre el fondo de la pagina y no sobre los
          mensajes (debajo viven el formulario de Confirmar venta, el selector
          de producto y el Historial, que no deben irse con el scroll), asi
          que su vidrio no desenfoca: .vidrio-plano. */}
      <div className={cn("vidrio-plano flex shrink-0 items-center gap-2 px-3 pb-2 pt-[calc(0.75rem+env(safe-area-inset-top))]", nombreQueResponde && "flex-wrap gap-y-1")}>
        <Link href="/chat" aria-label="Volver a mensajes" className="regresar shrink-0 rounded-full md:hidden">
          <Glass className="flex h-11 w-11 items-center justify-center rounded-full text-[color:var(--vidrio-tinta)]">
            <ChevronLeft aria-hidden="true" className="h-[22px] w-[22px]" strokeWidth={2.4} />
          </Glass>
        </Link>
        <Glass className="flex min-w-0 flex-1 items-center rounded-full">
          {otraCuenta ? (
            // El perfil se abre como la cuenta activa: aqui pide cambiar.
            <button
              type="button"
              onClick={() => otraCuenta.pedirCambio()}
              aria-haspopup="dialog"
              className="flex min-w-0 flex-1 items-center gap-2.5 rounded-full py-1 pl-1 pr-4 text-left"
              aria-label={etiquetaDelPerfil}
            >
              {contacto}
            </button>
          ) : otherUser ? (
            <Link
              href={`/vendedor/${otherUser.id}`}
              className="flex min-w-0 flex-1 items-center gap-2.5 rounded-full py-1 pl-1 pr-4"
              aria-label={etiquetaDelPerfil}
            >
              {contacto}
            </Link>
          ) : (
            // Con la cuenta cerrada o suspendida no hay perfil que abrir.
            <div className="flex min-w-0 flex-1 items-center gap-2.5 py-1 pl-1 pr-4">{contacto}</div>
          )}
        </Glass>
        {(hayQueVender || pendingOperation) && (
          <Button
            disabled={!otraCuenta && !operations.ready}
            aria-haspopup={otraCuenta ? "dialog" : undefined}
            data-interaccion-control={!pendingOperation && eligibleProduct && product && !showSaleForm ? "abrir_confirmacion_venta" : undefined}
            onClick={(event) => {
              // La venta se hace desde la cuenta del chat.
              if (otraCuenta) { otraCuenta.pedirCambio(); return; }
              if (pendingOperation) {
                historyOpenerRef.current = event.currentTarget;
                operations.reveal(pendingOperation);
                setExpandedOperations(previous => new Set([...previous, pendingOperation.intentMessageId ?? pendingOperation.id]));
                setShowHistoryModal(true); return;
              }
              if (!eligibleProduct || !product) { setShowProductSelector(true); return; }
              setSaleDraft(showSaleForm ? null : { productId: product.id, revision: activeProduct.revision });
            }}
            icon={<Handshake aria-hidden="true" />}
            // Tinta del vidrio y no el verde de marca: nada de verde dentro
            // del vidrio (guardrail de la spec).
            className="boton-venta-vidrio shrink-0"
          >
            Confirmar venta
          </Button>
        )}
        {/* En su propia fila y no dentro de la capsula: a 375 px, con Confirmar
            venta al lado, el truncado se comia justo el nombre de la cuenta. */}
        {nombreQueResponde && (
          <p className="basis-full truncate px-1 text-xs font-medium text-[color:var(--fg-muted)]">
            {respondesComo(nombreQueResponde)}
          </p>
        )}
      </div>

      {/* Aviso de intencion de compra no enviada. El comprador llego desde
          el CTA de "quiere comprar" pero el mensaje automatico no se pudo
          insertar (o el producto ya no es visible para el). Sin este aviso
          creeria que el vendedor ya fue notificado. shrink-0 para no comerle
          altura al scroll de mensajes dentro del flex column h-full. */}
      {buyIntentFailed && (
        <div
          role="status"
          className="mx-4 mb-2 shrink-0 rounded-xl border border-[color:var(--warning)]/30 bg-[color:var(--warning)]/10 px-4 py-3 text-sm text-[color:var(--fg)]"
        >
          No pudimos avisarle al vendedor que te interesa. Escríbele tú aquí abajo para que se entere.
        </div>
      )}
      {missingPurchaseIntent && (
        <div role="status" className="mx-4 mb-2 shrink-0 rounded-xl border border-[color:var(--warning)]/30 bg-[color:var(--warning)]/10 px-4 py-3 text-sm text-[color:var(--fg)]">
          Se abrió el chat sin avisar de una compra. Vuelve a la publicación y toca «Quiero comprarlo» o «Me interesa» para avisar al vendedor.
        </div>
      )}

      {/* En lugar de las operaciones y su historial: las ventas de este chat
          son de la cuenta del chat. */}
      {otraCuenta && (
        <div className="mx-4 mb-1 flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl bg-[color:var(--bg-elev-2)] py-2 pl-3 pr-2 text-xs shadow-[inset_0_0_0_1px_var(--brand-tint-strong)] dark:bg-[color:var(--card-2)]">
          <p className="min-w-0 flex-1 basis-48 py-1 text-fg-muted">{ventasSeManejanDesde(otraCuenta.nombre)}</p>
          {/* El secundario de components/ui, de 48 px: --fg sobre --card-2
              pasa de 4.5:1 en claro y en oscuro. El verde de marca en
              oscuro no llega (brand-hi sobre card-2, 3.66:1). */}
          <UiButton
            type="button"
            variant="secondary"
            size="lg"
            aria-haspopup="dialog"
            onClick={() => otraCuenta.pedirCambio()}
            className="ml-auto min-w-0 max-w-full"
          >
            <span className="truncate">{cambiarA(otraCuenta.nombre)}</span>
          </UiButton>
        </div>
      )}

      {!otraCuenta && salesStatus !== "ready" && <div className="mx-4 shrink-0 text-xs text-fg-muted" role="status">
        {salesStatus === "loading" ? "Cargando confirmaciones…" : <>
          No se pudieron actualizar las confirmaciones. <button type="button" className="min-h-12 font-semibold text-brand-texto"
            disabled={retryingSales || recovery === "denied"} onClick={() => retrySalesRef.current()}>{retryingSales ? "Reintentando…" : "Reintentar"}</button>
        </>}
      </div>}

      {/* Sale confirmation form */}
      {showSaleForm && (
        <SaleConfirmationForm
          key={claveDeVenta(saleDraft)}
          chatId={chatId}
          currentUserId={currentUserId}
          product={product}
          productRevision={activeProduct.revision}
          anterior={saleDraft.anterior}
          hayVentaPorConfirmar={hayVentaPorConfirmar}
          esOtraVenta={esOtraVenta}
          onClose={() => setSaleDraft(actual => actual && claveDeVenta(actual) === claveDeVenta(saleDraft) ? null : actual)}
          onCreated={() => alProponer(true)}
          onSinRespuesta={() => alProponer(false)}
          onProductRefresh={() => { syncChatRef.current(); router.refresh(); }}
        />
      )}
      <div className="mx-4 flex shrink-0 items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2">
          {(hayQueVender || showProductSelector) && (
            <button
              type="button"
              className="min-h-12 rounded-lg px-2 font-semibold text-brand-texto"
              aria-haspopup={otraCuenta ? "dialog" : undefined}
              onClick={() => {
                // El selector lee y elige como la cuenta activa: aqui pide cambiar.
                if (otraCuenta) otraCuenta.pedirCambio();
                else setShowProductSelector((value) => !value);
              }}
            >
              {showProductSelector ? "Cerrar selección" : product ? "Cambiar producto" : "Elegir producto"}
            </button>
          )}
          {product && !eligibleProduct && (
            <span className="text-muted-foreground">Este producto ya no está disponible para confirmar una venta.</span>
          )}
        </div>
        {clienteId && <BotonDeFicha ficha={ficha} />}
        {!otraCuenta && (
          <button
            ref={historyTriggerRef}
            type="button"
            onClick={(event) => { historyOpenerRef.current = event.currentTarget; setShowHistoryModal(true); }}
            className="inline-flex items-center gap-1.5 text-sm text-fg-muted hover:text-fg font-medium py-1 px-2.5 rounded-lg hover:bg-muted transition-colors ml-auto min-h-12"
            aria-label="Abrir historial de ventas del chat"
          >
            <Clock className="w-3.5 h-3.5" />
            <span>Historial</span>
          </button>
        )}
      </div>
      {!otraCuenta && showProductSelector && <ChatProductSelector key={activeProduct.revision} chatId={chatId} currentUserId={currentUserId} active={activeProduct}
        revisando={revisandoProducto}
        onRefresh={() => retryRecoveryRef.current()}
        onSinRespuesta={(revision) => {
          cortesDeProducto.current += 1; setRevisandoProducto(true); operations.anotarCambio(false); syncChatRef.current();
          return revision === revisionALaVista.current;
        }}
        onSelected={(next) => { operations.anotarCambio(true); applyProduct(next); syncChatRef.current(); }}
        onClose={() => { setSaleDraft(null); setShowProductSelector(false); }} />}
      {saleDraft && !showSaleForm && salesStatus === "ready" && <p role="status" className="mx-4 text-xs text-muted-foreground">
        El producto cambió o dejó de estar disponible. Revisa la selección y abre una nueva confirmación.
      </p>}

      {/* Product context — compact bar */}
      {product && (
        <BarraDeProducto
          {...(fichaDelProducto ? { href: fichaDelProducto, onNavigate: saveView } : {})}
          className={cn(
            "mx-4 my-2 flex items-center gap-2.5 rounded-xl bg-[color:var(--bg-elev-2)] dark:bg-[color:var(--card-2)] px-3 py-2 shadow-[inset_0_0_0_1px_var(--brand-tint-strong)]",
            fichaDelProducto && "transition-shadow hover:shadow-[inset_0_0_0_1px_var(--brand)]",
          )}
        >
          <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-md bg-[color:var(--bg-elev-2)] shadow-[inset_0_0_0_1px_var(--border)]">
            {product.imagen_principal ? (
              <img src={posterUrl(product.imagen_principal)} alt="" className="h-full w-full object-cover" />
            ) : (
              <span className="text-xs text-[color:var(--fg-muted)]">{inicialDeNombre(product.titulo, "")}</span>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="line-clamp-2 text-sm font-semibold text-[color:var(--fg)]">{product.titulo}</p>
            {/* precio es nullable (modo cotizacion/reservacion). Llamar
                .toLocaleString() directo sobre null reventaba el detalle del
                chat entero con un TypeError. */}
            <p className="text-[10px] text-brand-texto">
              {(() => {
                const precioFmt = formatPrice(product.precio);
                return precioFmt
                  ? <>{`${precioFmt} MXN`}<UnidadEnElChat key={product.id} supabase={supabase} productoId={product.id} /></>
                  : priceFallbackLabel(product.modo_precio);
              })()}
            </p>
          </div>
        </BarraDeProducto>
      )}

      {!otraCuenta && operations.error && <div role="alert" className={cn("mx-4 text-sm text-fg-muted", chatCerrado && "py-2")}>
        {operations.error} {operations.error === SESION_CERRADA
          ? <button type="button" className="min-h-12 min-w-12 font-semibold text-brand-texto" onClick={irAEntrar}>Entrar</button>
          : !chatCerrado && <button type="button" className="min-h-12 font-semibold text-brand-texto" onClick={operations.actualizar}>Actualizar operaciones</button>}
      </div>}
      {/* Mensajes y composer flotante. Las burbujas pasan por detras del
          composer (vidrio que si desenfoca); el hueco final las deja asomar
          completas cuando se baja del todo. */}
      <div className="relative min-h-0 flex-1">
      <div ref={scrollContainerRef} onScroll={() => { alMover(); if (nuevoAbajo && sigue()) setNuevoAbajo(false); }} onClick={alTocar} className="absolute inset-0 overflow-y-auto px-4 py-3 space-y-2">
        {/* A5.1: top sentinel + load-older indicator. The sentinel is a
            1px target the IntersectionObserver watches; when the user
            scrolls up far enough, loadOlder fires and the spinner shows
            until the next page resolves. When hasOlder becomes false the
            sentinel still mounts but the observer is not armed. */}
        {hasOlder && <div ref={topSentinelRef} className="h-px" aria-hidden="true" />}
        {isLoadingOlder && (
          <div className="flex justify-center py-2 text-[color:var(--fg-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        )}
        {loadOlderError && (
          <p className="px-2 py-1 text-center text-[10px] text-[color:var(--danger)]">
            {loadOlderError}
          </p>
        )}
        {loadOlderError && <BotonActualizar mensaje={loadOlderError} />}
        <div ref={contenidoRef} className="space-y-2">
        {messages.map((msg) => {
          // Avisos de Pago al recibir: centrados, sin responder ni reportar
          // (los escribe la base, no la otra persona).
          if (msg.message_type && esAvisoDePago(msg.message_type)) {
            return (
              <div key={msg.id} data-message-id={msg.id} className="flex justify-center px-2">
                <AvisoDePago texto={msg.texto} creadoAt={msg.created_at} />
              </div>
            );
          }
          // Igual con los de una venta por confirmar. El de la vencida lleva el boton: su tarjeta puede quedar muy arriba.
          if (msg.message_type && esAvisoDeVenta(msg.message_type)) {
            const vencida = msg.message_type === "venta_vencida" ? operationForMessage(operations.operations, msg) : undefined;
            const pedir = vencida && alVolverAPedir(vencida);
            return (
              <div key={msg.id} data-message-id={msg.id} className="flex justify-center px-2">
                <AvisoDeVenta texto={msg.texto} creadoAt={msg.created_at}>
                  {pedir && <BotonVolverAPedir alPedir={pedir} disabled={!operations.ready} />}
                </AvisoDeVenta>
              </div>
            );
          }
          const isOwn = msg.autor_id === currentUserId;
          const sinGuardar = msg.id.startsWith("temp-");
          const operation = llevaTarjeta(msg)
            ? operationForMessage(porCancelar ? [porCancelar, ...operations.operations] : operations.operations, msg)
            : undefined;
          // En el chat de otra cuenta, las de intencion y venta van como texto
          // de solo lectura (R8): sus operaciones no se consultan. En uno que
          // se cerro, igual las que ya no se pueden leer.
          const isOperation = !otraCuenta && llevaTarjeta(msg) && !(chatCerrado && !operation);
          // Read receipt: check if the OTHER party has read the message
          const isRead = isOwn
            ? (isBuyer ? msg.leido_por_vendedor : msg.leido_por_comprador)
            : false;

          return (
            <div
              key={msg.id}
              data-message-id={msg.id}
              tabIndex={msg.envio ? -1 : undefined}
              className={cn(
                "flex items-end gap-1 group",
                isOwn ? "justify-end" : "justify-start"
              )}
            >
              <div
                className={cn(
                  isOperation ? "w-full max-w-sm text-sm text-[color:var(--fg)]" : [
                    "max-w-[80%] rounded-2xl px-3.5 py-2 text-sm",
                    isOwn
                      ? "rounded-br-md bg-[color:var(--fg)] text-[color:var(--bg)]"
                      : "rounded-bl-md bg-[color:var(--sidebar-bg)] text-[color:var(--fg)]",
                  ]
                )}
              >
                <MessagePhotos
                  adjuntos={leerAdjuntos(msg.attachments)}
                  firmas={firmas}
                  esPropio={isOwn}
                />
                {/* Una foto sola viaja con texto vacio: pintar el parrafo
                    igual dejaria una linea en blanco bajo la imagen. */}
                {isOperation && (operation
                  ? tarjetaDeVenta(operation)
                  : <p className="text-sm text-fg-muted" role="status">{operations.error ?? "Consultando operación…"}</p>)}
                {!isOperation && msg.texto.trim() !== "" && (
                  <p className="whitespace-pre-wrap break-words">{msg.texto}</p>
                )}
                {attributionCaptureEnabled() && !isOwn && !msg.id.startsWith("temp-") &&
                  ["user_text", "purchase_intent"].includes(msg.message_type ?? "user_text") && (
                  <button type="button" className="mt-1 min-h-12 rounded-xl border border-border px-3 text-xs text-brand-texto focus-visible:outline-2 focus-visible:outline-primary"
                    aria-pressed={replyTo?.id === msg.id}
                    onClick={() => setReplyTo({ id: msg.id, label: cortarTexto(msg.texto.trim(), 80) || "Mensaje con foto" })}>
                    Responder a este mensaje
                  </button>
                )}
                {msg.envio?.fallo && (
                  <div role="alert" className="mt-1 flex flex-wrap items-center justify-end gap-x-3 text-xs">
                    {msg.envio.fallo.motivo && <p className="w-full">{msg.envio.fallo.motivo}</p>}
                    <span className="font-semibold">No se envió</span>
                    <button type="button" className="min-h-11 min-w-11 font-semibold underline underline-offset-2"
                      onClick={(event) => {
                        if (inFlightSendsRef.current.has(msg.id)) return;
                        // El boton se va mientras sale: sin esto, el teclado volvia al principio de la pagina.
                        event.currentTarget.closest<HTMLElement>("[data-message-id]")?.focus();
                        void sendMutation.mutate({ globo: msg, otraVez: true });
                      }}>
                      Reintentar
                    </button>
                  </div>
                )}
                {!msg.envio?.fallo && (
                  <div
                    className={cn(
                      "mt-1 flex items-center justify-end gap-1",
                      isOwn && !isOperation ? "opacity-70" : "text-[color:var(--fg-muted)]"
                    )}
                  >
                    <span suppressHydrationWarning className="text-[10px]">
                      {sinGuardar ? "Enviando…" : msg.created_at ? formatRelativeTime(msg.created_at) : null}
                    </span>
                    {isOwn && !sinGuardar && (
                      isRead
                        ? <CheckCheck className="w-3 h-3 text-[color:var(--trust-emerald)]" />
                        : <Check className="w-3 h-3 opacity-60" />
                    )}
                  </div>
                )}
              </div>
              {!isOwn && (otraCuenta ? (
                // Reportar escribe como la cuenta activa (/api/reports con su
                // cookie): en el chat de otra cuenta pide cambiar. Mismo icono
                // y lugar que el de abajo.
                <button
                  type="button"
                  onClick={() => otraCuenta.pedirCambio()}
                  aria-label="Reportar mensaje"
                  aria-haspopup="dialog"
                  // La misma zona para tocar que su gemelo, en report-menu-button.tsx.
                  className="relative rounded-full p-1.5 text-muted-foreground opacity-40 transition-opacity hover:bg-muted hover:text-foreground group-hover:opacity-100 after:absolute after:-top-3.5 after:-right-3.5 after:-bottom-1 after:-left-1 after:content-['']"
                >
                  <MoreVertical size={14} aria-hidden="true" />
                </button>
              ) : (
                // Botón de reportar mensaje. Visible siempre con baja opacidad,
                // se intensifica al hover. Patrón cross-platform (evita
                // colisión con long-press nativo de Capacitor en Android).
                // TODO(capacitor): si en device real este UX no encaja, migrar
                // a long-press con bloqueo de selección nativa.
                <ReportMenuButton
                  targetType="message"
                  targetId={msg.id}
                  targetLabel={cortarTexto(msg.texto.trim(), 60) || "Foto enviada en el chat"}
                  iconSize={14}
                  ariaLabel="Reportar mensaje"
                  className="opacity-40 group-hover:opacity-100 transition-opacity"
                />
              ))}
            </div>
          );
        })}
        {/* El mensaje de la venta puede no verse desde aqui: con un bloqueo cada quien solo ve los suyos. */}
        {porCancelar && !messages.some((msg) => llevaTarjeta(msg) && operationForMessage([porCancelar], msg)) && (
          <div className="w-full max-w-sm">{tarjetaDeVenta(porCancelar)}</div>
        )}
        {/* Sin ventas que leer (un bloqueo, una cuenta oculta) no hay tarjetas
            donde poner los pagos: se leen aparte. Tambien con la bandera
            apagada: el bloqueo le esconde al vendedor los avisos de pago, que
            firma el comprador, y sin la tarjeta no puede teclear el codigo. */}
        {!otraCuenta && operations.error && operations.operations.length === 0 && (
          <PagosSinVentas chatId={chatId} userId={currentUserId} vuelta={pagos.vuelta} onCambio={refrescarPagos} />
        )}
        </div>
        {(recovery !== "synced" || liveConnection === "pending") && (
          <div className="px-4 py-2 text-sm text-muted-foreground">
            <p role="status" aria-live="polite">{recovery === "denied" ? "Esta conversación ya no está disponible para tu cuenta." : recovery === "recovering" ? "Actualizando mensajes…" : recovery === "more" ? "Hay mensajes pendientes de recuperar." : recovery === "pending" ? "No se pudieron actualizar los mensajes. Reintenta." : "Conexión en vivo pendiente. Puedes enviar mensajes y reintentar."}</p>
            {recovery !== "recovering" && recovery !== "denied" && <button type="button" className="mt-2 min-h-12 rounded-lg border border-border px-3 text-fg focus-visible:outline-2 focus-visible:outline-primary" onClick={() => retryRecoveryRef.current()}>
              {recovery === "more" ? "Cargar mensajes pendientes" : "Reintentar"}
            </button>}
          </div>
        )}
        {/* El final de la lista mide lo que el composer flotante: al bajar
            del todo (y al llegar un mensaje), la ultima burbuja queda entera
            por encima de el y no detras. */}
        <div ref={messagesEndRef} aria-hidden="true" style={{ height: 64 }} />
      </div>

      {/* Composer flotante, «iOS 26 Flotante»: el boton de fotos en su
          circulo y, aparte, la capsula de escribir con el enviar (↑) dentro.
          Sin fondo propio: entre los dos se ven los mensajes. */}
      <div ref={composerRef} className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex flex-col">
        {nuevoAbajo && recovery !== "denied" && (
          <button
            type="button"
            onClick={bajarAlNuevo}
            className="pointer-events-auto absolute bottom-full left-1/2 mb-2 inline-flex min-h-11 -translate-x-1/2 items-center gap-1.5 rounded-full border border-border bg-card px-4 text-sm font-semibold text-brand-texto shadow-[var(--shadow-sm)] focus-visible:outline-2 focus-visible:outline-primary"
          >
            <ChevronDown className="size-4" aria-hidden="true" />
            Mensaje nuevo
          </button>
        )}
        {attributionCaptureEnabled() && inquiryProduct && !replyTo && inquiryProduct.id !== product?.id && (
          <p className="mx-3 truncate rounded-xl border border-border bg-card px-3 py-2 text-sm">Consulta sobre {inquiryProduct.titulo}</p>
        )}
        {replyTo && (
          <div className="pointer-events-auto mx-3 flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 text-sm">
            <p className="min-w-0 truncate" role="status">Respondiendo: {replyTo.label}</p>
            <button type="button" className="min-h-12 shrink-0 rounded-xl px-3 text-brand-texto focus-visible:outline-2 focus-visible:outline-primary"
              onClick={() => setReplyTo(null)}>Quitar selección</button>
          </div>
        )}
        {sendError && (
          <p className="pointer-events-auto mx-4 mb-1 self-start rounded-xl bg-[color:var(--card)] px-3 py-1.5 text-xs text-[color:var(--danger)] shadow-[var(--shadow-sm)]">
            {sendError}
          </p>
        )}
        <div className="pointer-events-auto">
          <PhotoTray
            fotos={fotos}
            onQuitar={(i) => setFotos((prev) => prev.filter((_, j) => j !== i))}
            ocupado={subiendo}
          />
        </div>
        <SugerenciasDeRespuestas respuestas={respuestas} id="respuestas-sugeridas" />
        <form
          onSubmit={handleSend}
          className="pointer-events-auto flex items-end gap-2 px-3 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] [.keyboard-open_&]:!pb-2"
        >
          <PhotoPickerButton
            onElegir={elegirFotos}
            restantes={MAX_ADJUNTOS_POR_MENSAJE - fotos.length}
            disabled={subiendo || recovery === "denied"}
            vidrio
          />
          <Glass className="flex min-h-11 min-w-0 flex-1 items-center gap-1 rounded-[22px] py-1 pl-4 pr-1">
            {/* Hasta cinco renglones (7.5em) y sin pasar del 40 % de la pantalla:
                con el teclado abierto y el telefono acostado queda muy poca. */}
            <textarea
              ref={campoRef}
              rows={1}
              value={input}
              disabled={recovery === "denied"}
              onChange={(e) => respuestas.alEscribir(e.target.value)}
              onKeyDown={alTeclear}
              // Con «/» la caja elige de una lista, y asi lo anuncian los lectores de
              // pantalla. Sin role="combobox": un campo de varios renglones no lo admite.
              aria-autocomplete={haySugeridas ? "list" : undefined}
              aria-haspopup={haySugeridas ? "listbox" : undefined}
              aria-controls={haySugeridas ? "respuestas-sugeridas" : undefined}
              aria-activedescendant={haySugeridas ? `respuestas-sugeridas-${respuestas.indice}` : undefined}
              maxLength={2000}
              placeholder={cuenta ? escribeComo(cuenta.nombre) : "Escribe un mensaje..."}
              // campo-sin-anillo: sin la linea verde del :focus-visible global
              // al escribir (pedido de Pedro, 22-nov; globals.css).
              className="campo-sin-anillo max-h-[min(7.5em+0.75rem,40vh)] min-w-0 flex-1 resize-none bg-transparent py-1.5 text-sm leading-normal text-[color:var(--fg)] outline-none placeholder:truncate placeholder:text-[color:var(--fg-muted)]"
            />
            <BotonDeRespuestas respuestas={respuestas} disabled={recovery === "denied"} />
            <button
              type="submit"
              disabled={(!input.trim() && fotos.length === 0) || subiendo || recovery === "denied"}
              aria-label="Enviar mensaje"
              data-interaccion-control="enviar_mensaje"
              // El foco sigue en la caja: si no, el teclado del telefono se cierra en cada envio.
              onMouseDown={(e) => e.preventDefault()}
              // Tinta del vidrio, no el verde de marca: nada de verde dentro
              // de la capsula (guardrail de la spec).
              className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center self-end rounded-full bg-[color:var(--vidrio-tinta)] text-[color:var(--bg)] transition-opacity after:absolute after:-inset-1 after:content-[''] active:opacity-80 disabled:opacity-30"
            >
              {subiendo ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ArrowUp className="h-[18px] w-[18px]" strokeWidth={2.6} aria-hidden="true" />}
            </button>
          </Glass>
        </form>
      </div>
      </div>
      <HojaDeRespuestas respuestas={respuestas} />
      {clienteId && <HojaDeFicha ficha={ficha} nombre={nombreDelOtro} />}
      {!otraCuenta && (
        <ChatSalesHistoryDrawer
          open={showHistoryModal}
          onClose={() => setShowHistoryModal(false)}
          currentUserId={currentUserId}
          stateKey={`${currentUserId}:${chatId}`}
          model={operations}
          expanded={expandedOperations}
          onToggle={toggleOperation}
          onBeforeProduct={saveView}
          onRestoreFocus={() => {
            // Al volver a pedir una venta desde aqui, el foco ya esta en su formulario.
            if (document.activeElement?.id === "sale-form-title") return;
            (historyOpenerRef.current ?? historyTriggerRef.current)?.focus();
          }}
          tienePago={(op) => !!op.saleId && !!pagos.porVenta.get(op.saleId)?.orden}
          ofrecePago={ofrecePago}
          reembolso={reembolso}
          alVolverAPedir={alVolverAPedir}
        />
      )}
    </div>
  );
}
