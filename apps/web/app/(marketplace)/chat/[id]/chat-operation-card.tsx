"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Check, ChevronDown, Clock, X } from "lucide-react";
import { formatPrice, TRUST_POINTS } from "@vicino/shared";
import { ConfirmacionCuenta } from "@/components/cuentas/confirmacion-cuenta";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { RESPUESTA_GUARDADA } from "@/lib/chat/intento-de-respuesta";
import { operacionCerrada, type ChatOperation, type OperationAction, type OperationProposal } from "@/lib/chat/operations";
import { diaYHora } from "@/lib/citas/dia-y-hora";
import { partesEnPuebla } from "@/lib/comunidades/eventos/hora-puebla";
import type { Reembolso } from "@/lib/pagos/reembolsos";
import { cn } from "@/lib/utils";
import { BotonVolverAPedir } from "./venta-vencida";

export interface ChatOperationCardProps {
  operation: ChatOperation; currentUserId: string; expanded: boolean; onToggle: () => void;
  busy: boolean; disabled?: boolean; error?: string; onBeforeProduct?: () => void;
  onAction: (action: OperationAction, proposal?: OperationProposal) => Promise<boolean>;
  /** Pago al recibir: la tarjeta de la orden o el boton para pagar (T-22). */
  pago?: React.ReactNode;
  /** Con orden de Pago al recibir la venta se cierra con el codigo o cancelando la orden: sin confirmar ni rechazar. */
  accionesDeVentaOcultas?: boolean;
  /** Si quien compra puede pagarla con tarjeta al recibir. null: todavia no se sabe. */
  ofrecePago?: boolean | null;
  /** Lo que se devolvio de su pago. La venta sigue «completed» en la base. */
  reembolso?: Reembolso | null;
  /** Abre el formulario con los datos de una venta vencida. Sin esto, la tarjeta no lo ofrece. */
  onVolverAPedir?: () => Promise<string | null>;
  /** El chat se cerró (un bloqueo, una cuenta oculta): la venta solo se puede cancelar, y a la otra persona no se le avisa. */
  sinConversacion?: boolean;
}
const labels: Record<ChatOperation["status"], string> = {
  requested: "Solicitud de compra", accepted: "Compra aceptada", pending_confirmation: "Pendiente",
  completed: "Venta completada", rejected: "Venta rechazada", cancelled: "Venta cancelada", expired: "Venta vencida", legacy: "Solicitud anterior",
};
/** Lo que apunta la base al cerrar una venta porque su pago se cancelo. Es para ella: a la persona se le dice «cancelada». */
const CERRADA_POR_SU_PAGO = "pago_al_recibir";
const control = "inline-flex min-h-12 items-center justify-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50";

/** Va despues de lo que se espera. La base cierra la venta hasta unas horas despues de vencida. */
function PlazoParaConfirmar({ hasta, meToca, sinConversacion }: { hasta: string; meToca: boolean; sinConversacion: boolean }) {
  const [ahora, setAhora] = useState(() => Date.now());
  useEffect(() => {
    const intervalo = setInterval(() => setAhora(Date.now()), 30_000);
    return () => clearInterval(intervalo);
  }, []);
  const { fecha, hora } = partesEnPuebla(hasta);
  const cuando = diaYHora(fecha, hora);
  const termino = ahora >= Date.parse(hasta);
  if (sinConversacion) {
    return termino
      ? ` Su plazo terminó el ${cuando}: puedes cancelarla o esperar a que se cierre sola.`
      : ` Puedes cancelarla o dejar que venza: su plazo termina el ${cuando}.`;
  }
  if (termino) return ` El plazo para confirmar terminó el ${cuando}.`;
  return meToca ? ` Tienes hasta el ${cuando}.` : ` Tiene hasta el ${cuando} para confirmar.`;
}

/** Lo que se pregunta antes de cerrarla. Los puntos los resta handle_sale_cancellation, y solo si ya hay venta. */
function preguntaDeCierre(op: ChatOperation, currentUserId: string, sinConversacion: boolean) {
  const isBuyer = currentUserId === op.buyerId;
  const cancela = sinConversacion || (op.saleId !== null && currentUserId === op.initiatedBy);
  const verbo = cancela ? "Cancelar" : "Rechazar";
  const puntos = -(isBuyer ? TRUST_POINTS.cancelSaleBuyer : TRUST_POINTS.cancelSaleSeller);
  const loQuePasa = sinConversacion ? "Se cierra y no se puede deshacer." : `Se cierra y le avisamos ${isBuyer ? "al vendedor" : "al comprador"}. No se puede deshacer.`;
  return {
    boton: sinConversacion ? "Cancelar venta" : cancela ? "Cancelar confirmación" : "Rechazar venta",
    titulo: `¿${verbo} la venta?`,
    descripcion: `${loQuePasa}${op.saleId ? ` ${verbo} resta ${puntos} puntos de confianza.` : ""}`,
    confirmar: `Sí, ${verbo.toLowerCase()}`,
  };
}

export function ChatOperationCard({ operation: op, currentUserId, expanded, onToggle, busy, disabled, error, onAction, onBeforeProduct, pago, accionesDeVentaOcultas = false, ofrecePago = false, reembolso, onVolverAPedir, sinConversacion = false }: ChatOperationCardProps) {
  const detailId = useId();
  const [proposing, setProposing] = useState(false);
  const [price, setPrice] = useState(op.price?.toString() ?? "");
  const [quantity, setQuantity] = useState(op.quantity.toString());
  const [notes, setNotes] = useState(op.notes ?? "");
  const [closing, setClosing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const detailsRef = useRef<HTMLButtonElement>(null);
  const isBuyer = currentUserId === op.buyerId;
  const terminal = operacionCerrada(op.status);
  const canRespond = op.canRespond && !accionesDeVentaOcultas;
  const canConfirm = op.canConfirm && !accionesDeVentaOcultas;
  const canReject = op.canReject && !accionesDeVentaOcultas;
  const cerradaPorSuPago = op.cancelReason === CERRADA_POR_SU_PAGO;
  const reembolsada = op.status === "completed" && reembolso?.queda === 0;
  const completada = op.status === "completed" && !reembolsada;
  const guardada = error === RESPUESTA_GUARDADA;
  const detailTitle = op.kind === "service" ? "Servicio" : "Producto";
  const confirmLabel = isBuyer ? (op.kind === "service" ? "Confirmar servicio recibido" : "Confirmar recepción") : "Confirmar venta";
  const cierre = preguntaDeCierre(op, currentUserId, sinConversacion);
  // Sin saber en qué quedó la venta, o con un pago en medio, no hay nada que contestar: la pregunta se cierra de verdad
  // y no solo deja de verse, para que no salga sola cuando el botón vuelve.
  if ((closing && (disabled || !canReject)) || (confirming && (disabled || !canConfirm))) { setClosing(false); setConfirming(false); }
  const productHref = op.product?.slug ? `/${encodeURIComponent(op.product.categoria)}/${encodeURIComponent(op.product.slug)}` : null;
  async function submitProposal(event: React.FormEvent) {
    event.preventDefault();
    if (await onAction("accept", { price: Number(price), quantity: Number(quantity), notes: notes.trim() || undefined })) setProposing(false);
  }
  return (
    <section aria-label={`Operación: ${op.title}`} className="min-w-0 space-y-2 rounded-2xl border border-border bg-card p-3 text-fg font-sans">
      <div className="flex flex-wrap items-start gap-2">
        <h3 className="min-w-0 flex-1 line-clamp-2 break-words font-display text-base font-semibold leading-snug">{op.title}</h3>
        <span className={cn("inline-flex max-w-full items-center gap-1 rounded-full bg-card-2 px-2 py-1 text-xs font-medium", completada && "bg-brand-tint text-brand-texto")}>
          {completada ? <Check size={14} aria-hidden /> : terminal ? <X size={14} aria-hidden /> : <Clock size={14} aria-hidden />}
          {reembolsada ? "Venta reembolsada" : labels[cerradaPorSuPago && op.status === "rejected" ? "cancelled" : op.status]}
        </span>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 text-sm">
        <span className="font-display font-semibold text-brand-texto">{op.price === null ? "Por acordar" : `${formatPrice(op.price)} MXN total`}</span>
        <span>{op.quantity} {op.quantity === 1 ? "unidad" : "unidades"}</span>
      </div>
      {op.status === "legacy" && <p className="text-sm text-fg-muted">Solicitud anterior sin condiciones verificables.</p>}
      {/* En la conversacion ya lo dice la tarjeta de su pago. */}
      {completada && reembolso && !pago && <p className="text-sm text-fg-muted">Se reembolsaron {formatPrice(reembolso.devuelto / 100)}.</p>}
      {!terminal && !accionesDeVentaOcultas && <p className="text-sm text-fg-muted">
        {sinConversacion ? "Por ahora no se puede confirmar."
          : op.canRespond ? "Acepta la compra; el comprador confirmará la recepción."
          : op.status === "requested" ? "Esperando respuesta del vendedor."
            : op.canConfirm ? !isBuyer ? "Confirma tras entregar el producto o servicio."
              : ofrecePago ? "Si no pagas con tarjeta, confirma tras recibir y revisar lo acordado." : "Confirma tras recibir y revisar lo acordado."
            : isBuyer ? "Esperando al vendedor." : "Esperando al comprador."}
        {op.confirmBy && <PlazoParaConfirmar hasta={op.confirmBy} meToca={op.canConfirm} sinConversacion={sinConversacion} />}
      </p>}
      {!terminal && accionesDeVentaOcultas && !pago && <p className="text-sm text-fg-muted">Se paga con tarjeta: sigue el pago en la conversación.</p>}
      <div className="flex flex-wrap items-center justify-between gap-1">
        <button ref={detailsRef} type="button" onClick={onToggle} aria-expanded={expanded} aria-controls={detailId} className={cn(control, "text-brand-texto")}>
          {expanded ? "Ocultar detalles" : "Ver detalles"}<ChevronDown size={16} aria-hidden className={cn("transition-transform", expanded && "rotate-180")} />
        </button>
        {productHref ? <Link href={productHref} onNavigate={onBeforeProduct} className={cn(control, "text-brand-texto")}>
          Ver producto <ArrowUpRight size={16} aria-hidden />
        </Link> : !sinConversacion && <span className="text-sm text-fg-muted">Producto no disponible</span>}
      </div>
      <div id={detailId} hidden={!expanded} className="space-y-2 rounded-xl bg-card-2 p-3 text-sm break-words">
        <p><strong>{detailTitle}:</strong> {op.title}</p>
        <p><strong>Precio acordado total:</strong> {op.price === null ? "Por acordar" : `${formatPrice(op.price)} MXN`} por {op.quantity} {op.quantity === 1 ? "unidad" : "unidades"}.</p>
        {op.notes && <p><strong>Notas:</strong> {op.notes}</p>}
        <p><strong>Tú:</strong> {isBuyer ? "comprador" : "vendedor"}. <strong>Contraparte:</strong> {isBuyer ? "vendedor" : "comprador"}.</p>
        <p><strong>Inició:</strong> {op.initiatedBy === currentUserId ? "Tú" : "La contraparte"}.</p>
        <p><strong>Fecha:</strong> <time dateTime={op.createdAt}>{new Date(op.createdAt).toLocaleString("es-MX")}</time></p>
        {op.completedAt && <p>Completada: <time dateTime={op.completedAt}>{new Date(op.completedAt).toLocaleString("es-MX")}</time></p>}
        {op.cancelledAt && <p>Cancelada: <time dateTime={op.cancelledAt}>{new Date(op.cancelledAt).toLocaleString("es-MX")}</time></p>}
        {op.cancelReason && !cerradaPorSuPago && <p>Motivo: {op.cancelReason}</p>}
        <p>{op.buyerConfirmed ? "Comprador confirmado" : "Comprador pendiente"} · {op.sellerConfirmed ? "Vendedor confirmado" : "Vendedor pendiente"}</p>
      </div>
      {error && <p role={guardada ? "status" : "alert"} className={cn("rounded-lg bg-card-2 p-2 text-sm", !guardada && "text-danger")}>{error}</p>}
      {error && <BotonActualizar mensaje={error} />}
      {busy && !error && <p role="status" className="text-sm text-fg-muted">Guardando respuesta…</p>}
      {canRespond && <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy || disabled} onClick={() => op.price === null ? setProposing(true) : void onAction("accept")}
          data-interaccion-control={op.price !== null ? "aceptar_intencion_venta" : !proposing ? "proponer_condiciones_venta" : undefined}
          className={cn(control, "flex-1 bg-brand text-white")}>Confirmar venta</button>
        <button type="button" disabled={busy || disabled} onClick={() => setProposing(value => !value)}
          data-interaccion-control={!proposing ? "proponer_condiciones_venta" : undefined}
          className={cn(control, "border border-border bg-card-2")}>Ajustar condiciones</button>
      </div>}
      {proposing && canRespond && <form onSubmit={submitProposal} className="space-y-2 rounded-xl bg-card-2 p-3">
        <p className="text-sm">Total y cantidad acordados; el comprador confirmará la recepción.</p>
        <label className="block text-sm">Precio acordado total (MXN)<input aria-label="Precio acordado total (MXN)" required type="number" min="0.01" max="99999999" step="0.01" value={price} onChange={e => setPrice(e.target.value)} disabled={busy} className="mt-1 min-h-12 w-full rounded-lg border border-border bg-card px-3" /></label>
        <label className="block text-sm">Cantidad<input aria-label="Cantidad" required type="number" min="1" max="9999" step="1" value={quantity} onChange={e => setQuantity(e.target.value)} disabled={busy} className="mt-1 min-h-12 w-full rounded-lg border border-border bg-card px-3" /></label>
        <label className="block text-sm">Notas (opcional)<textarea aria-label="Notas (opcional)" maxLength={1000} value={notes} onChange={e => setNotes(e.target.value)} disabled={busy} className="mt-1 min-h-12 w-full rounded-lg border border-border bg-card px-3 py-2" /></label>
        <button disabled={busy || disabled} data-interaccion-control="aceptar_intencion_venta" className={cn(control, "w-full bg-brand text-white")}>Enviar propuesta</button>
      </form>}
      {(canConfirm || canReject) && <div className="flex flex-wrap gap-2">
        {canConfirm && <button ref={confirmRef} type="button" disabled={busy || disabled}
          onClick={() => isBuyer && ofrecePago !== false ? setConfirming(true) : void onAction("confirm")}
          data-interaccion-control={isBuyer ? "confirmar_comprador" : "confirmar_vendedor"}
          className={cn(control, "flex-1", isBuyer && ofrecePago ? "border border-border bg-card-2" : "bg-brand text-white")}>{confirmLabel}</button>}
        {canReject && <button ref={closeRef} type="button" onClick={() => setClosing(true)} disabled={busy || disabled}
          data-interaccion-control={op.saleId ? "cancelar_operacion" : "rechazar_intencion_compra"}
          className={cn(control, "flex-1 border border-border bg-card-2")}>{cierre.boton}</button>}
      </div>}
      <ConfirmacionCuenta open={closing && canReject} onClose={() => setClosing(false)} pendiente={false}
        titulo={cierre.titulo} descripcion={cierre.descripcion} confirmar={cierre.confirmar} cancelar="No, volver" botones="lg"
        onConfirmar={() => { setClosing(false); void onAction("reject"); }}
        restaurarFoco={() => { (closeRef.current?.disabled === false ? closeRef : detailsRef).current?.focus(); }} />
      {/* Confirmar cierra la venta, y con ella el pago con tarjeta. */}
      <ConfirmacionCuenta open={confirming && canConfirm} onClose={() => setConfirming(false)} pendiente={false}
        titulo="¿Ya recibiste el producto?"
        descripcion={ofrecePago ? "Al confirmar se cierra la venta y ya no podrás pagarla con tarjeta. Hazlo solo si ya lo tienes y lo pagaste de otra forma." : "Al confirmar se cierra la venta. Hazlo solo si ya lo tienes."}
        confirmar="Sí, ya lo recibí" cancelar="No, volver" botones="lg"
        onConfirmar={() => { setConfirming(false); void onAction("confirm"); }}
        restaurarFoco={() => { (confirmRef.current?.disabled === false ? confirmRef : detailsRef).current?.focus(); }} />
      {pago}
      {onVolverAPedir && <BotonVolverAPedir alPedir={onVolverAPedir} disabled={busy || disabled} />}
      {op.status === "completed" && op.saleId && op.productId && <Link href={`/historial/review?sale=${op.saleId}&type=${isBuyer ? "buyer_to_seller" : "seller_to_buyer"}&product=${op.productId}`} onNavigate={onBeforeProduct} className={cn(control, "w-full text-brand-texto")}>Escribir reseña verificada</Link>}
    </section>
  );
}
