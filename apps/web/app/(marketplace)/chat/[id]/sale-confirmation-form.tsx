"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, Package, Send, X } from "lucide-react";
import { useCobroConTarjeta } from "@/hooks/use-cobro-con-tarjeta";
import { avisarTarde } from "@/lib/chat/avisar-tarde";
import type { ProductoChat } from "@/lib/chat/producto-activo";
import { importeVenta, precioFijo, totalPrecioFijo } from "@/lib/chat/precio-confirmacion";
import { proponerVenta } from "@/lib/chat/proponer-venta";
import type { VentaAnterior } from "@/lib/chat/venta-vencida";
import { posterUrl } from "@/lib/video-thumbnail";
import styles from "./sale-confirmation-form.module.css";

type Quote = { fixed: boolean; unitPrice: number | null };
/** `cerrar` quita del chat el formulario de ese borrador, aunque en ese momento no se vea. */
const drafts = new Map<string, { price: string; quantity: string; notes: string; quote: Quote; uncertain: boolean; stale: boolean; operation: { key: string; signature: string } | null; cerrar: () => void }>();
/** La clave de lo que se mandó desde cada borrador y todavía no contestan. */
const enCamino = new Map<string, string>();

const SIN_RESULTADO = "No pudimos comprobar el resultado. Reintenta con los mismos datos; no se creará otra confirmación.";
const YA_ESTABA = "Esta venta ya se había registrado; está en el historial del chat. Si es una nueva, toca «Confirmar venta» otra vez.";
const HAY_OTRA = "Este chat ya tiene otra venta por confirmar. Confírmenla o cancélenla antes de volver a mandar la tuya.";

/** Ya se sabe en qué quedó. Su formulario se cierra aunque el chat no lo esté enseñando: si no, volvería a salir en blanco y con otra clave. */
function olvidarVenta(draftKey: string): void {
  const cerrar = drafts.get(draftKey)?.cerrar;
  drafts.delete(draftKey);
  enCamino.delete(draftKey);
  cerrar?.();
}

/**
 * Con una venta por confirmar en el chat, la que quedó en duda se aclaró: o es esa, o no está por confirmar. Si es otra (`esOtra`),
 * lo escrito se queda y ya se puede cambiar, con su clave: si había quedado y ya se cerró, mandar lo mismo no crea otra.
 */
export function olvidarVentasEnDuda(currentUserId: string, chatId: string, esOtra = false): void {
  for (const [clave, borrador] of drafts) {
    if (!borrador.uncertain || !clave.startsWith(`${currentUserId}:${chatId}:`)) continue;
    if (!esOtra) { olvidarVenta(clave); continue; }
    // De la que va en camino lo dirá su respuesta; la que lleva el precio viejo ya dice por qué no sale.
    if (enCamino.has(clave) || borrador.stale) continue;
    drafts.set(clave, { ...borrador, uncertain: false });
    abiertos.get(clave)?.(HAY_OTRA, { uncertain: false, stale: false });
  }
}

/** Cómo queda el formulario: si no se sabe si la venta se registró, si el precio ya es otro, y si lo que se mande ahora es otra venta. */
interface ComoQueda { uncertain: boolean; stale: boolean; otra?: boolean }
/** El formulario abierto de cada borrador. Puede no ser el que la mandó: se cerró y se volvió a abrir mientras contestaban. */
const abiertos = new Map<string, (motivo: string, queda: ComoQueda) => void>();

/** Dice por qué no salió: en el formulario si está abierto, y si no, aparte. */
function decirQueNoSalio(draftKey: string, motivo: string, queda: ComoQueda): void {
  const abierto = abiertos.get(draftKey);
  if (abierto) return abierto(motivo, queda);
  const guardado = drafts.get(draftKey);
  if (guardado) drafts.set(draftKey, { ...guardado, ...queda });
  avisarTarde(queda.uncertain ? "No sabemos si la venta se registró. Si quedó, la verás en el chat." : `La venta no se registró. ${motivo}`);
}

interface SaleConfirmationFormProps {
  chatId: string;
  currentUserId: string;
  product: ProductoChat | null;
  productRevision: number;
  /** Quita este formulario, se vea o no. El que se haya abierto para otra venta se queda. */
  onClose: () => void;
  onCreated?: () => void;
  /** Se cortó: no se sabe si quedó. */
  onSinRespuesta?: () => void;
  onProductRefresh?: () => void;
  /** Ya hay una en el chat: la tarjeta de esta, o la de otra que no deja abrirla. */
  hayVentaPorConfirmar?: boolean;
  /** Es la de otra: el formulario no se cierra, y lo escrito se queda. */
  esOtraVenta?: boolean;
  /** La venta vencida que se vuelve a pedir: el formulario empieza con sus datos. */
  anterior?: VentaAnterior;
}

export function SaleConfirmationForm({
  chatId,
  currentUserId,
  product,
  productRevision,
  onClose,
  onCreated,
  onSinRespuesta,
  onProductRefresh,
  hayVentaPorConfirmar = false,
  esOtraVenta = false,
  anterior,
}: SaleConfirmationFormProps) {
  const [precio, setPrecio] = useState((anterior?.total ?? product?.precio)?.toString() ?? "");
  const [cantidad, setCantidad] = useState((anterior?.cantidad ?? 1).toString());
  const [notas, setNotas] = useState(anterior?.notas ?? "");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [stale, setStale] = useState(false);
  // Freeze the displayed offer for this draft, including an ambiguous retry.
  // Catalog refreshes must never silently change the submitted amount.
  const [quote, setQuote] = useState<Quote>({ fixed: precioFijo(product), unitPrice: product?.precio ?? null });
  const [imageFailed, setImageFailed] = useState(false);

  // Se abre arriba de la conversacion, lejos del boton que se toco.
  const titulo = useRef<HTMLHeadingElement>(null);
  const ventaAnterior = anterior?.id;
  useEffect(() => { if (ventaAnterior) titulo.current?.focus(); }, [ventaAnterior]);

  const operation = useRef<{ key: string; signature: string } | null>(null);
  const draftKey = `${currentUserId}:${chatId}:${product?.id}:${productRevision}:${ventaAnterior ?? ""}`;
  useEffect(() => {
    const saved = drafts.get(draftKey);
    let active = true;
    if (saved) {
      queueMicrotask(() => {
        if (!active) return;
        setPrecio(saved.price); setCantidad(saved.quantity); setNotas(saved.notes); setQuote(saved.quote);
        setUncertain(saved.uncertain); setStale(saved.stale); operation.current = saved.operation;
        setLoading(enCamino.has(draftKey));
      });
    }
    return () => { active = false; };
  }, [draftKey]);
  useEffect(() => {
    // Mientras no contesten tampoco se sabe: si se cierra, al volver es la misma venta y con la misma clave.
    drafts.set(draftKey, { price: precio, quantity: cantidad, notes: notas, quote, uncertain: uncertain || loading, stale, operation: operation.current, cerrar: onClose });
    if (drafts.size > 20) drafts.delete(drafts.keys().next().value!);
  }, [draftKey, precio, cantidad, notas, quote, uncertain, stale, loading, onClose]);
  useEffect(() => {
    const contestaron = (motivo: string, queda: ComoQueda) => {
      setLoading(false);
      setError(motivo);
      setUncertain(queda.uncertain);
      setStale(queda.stale);
      if (queda.otra) operation.current = null;
    };
    abiertos.set(draftKey, contestaron);
    return () => { if (abiertos.get(draftKey) === contestaron) abiertos.delete(draftKey); };
  }, [draftKey]);
  // Al volver la señal aparece su tarjeta, y el formulario en duda ya no hace falta.
  useEffect(() => {
    if (!hayVentaPorConfirmar || !uncertain || loading) return;
    olvidarVentasEnDuda(currentUserId, chatId, esOtraVenta);
  }, [hayVentaPorConfirmar, esOtraVenta, uncertain, loading, currentUserId, chatId]);
  const eligible = !!product && product.estatus === "disponible" && !product.is_hidden;
  const fixedTotal = totalPrecioFijo(quote.unitPrice, cantidad);
  const invalidTotal = quote.fixed && fixedTotal === null;
  const vende = product?.creador_id === currentUserId;
  const cobraConTarjeta = useCobroConTarjeta(vende ? currentUserId : null);
  const aviso = error || (uncertain && !loading ? SIN_RESULTADO : "");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const agreedTotal = quote.fixed ? fixedTotal : Number(precio);
    if (!product || !eligible || stale || agreedTotal === null || enCamino.has(draftKey)) return;
    setError("");
    setLoading(true);

    const payload = {
      productId: product.id,
      chatId,
      precioAcordado: agreedTotal,
      cantidad: Number(cantidad),
      notas: notas.trim() || undefined,
      expectedRevision: productRevision,
    };
    const signature = JSON.stringify(payload);
    if (!operation.current || operation.current.signature !== signature) {
      operation.current = { key: crypto.randomUUID(), signature };
    }
    const { key } = operation.current;
    enCamino.set(draftKey, key);

    // null: se cortó.
    const result = await proponerVenta({ ...payload, idempotencyKey: key }).catch(() => null);
    setLoading(false);
    // Su tarjeta salió antes de que contestaran: ya no hay duda, y lo que esté abierto es para otra venta.
    const yaSeSabia = enCamino.get(draftKey) !== key;
    if (!yaSeSabia) enCamino.delete(draftKey);

    if (result && !("error" in result)) {
      onCreated?.();
      if (yaSeSabia) return;
      const abierto = abiertos.get(draftKey);
      // Quedó desde la vez que se cortó, y ya se cerró: la siguiente es otra venta y lleva otra clave.
      if (abierto && result.repeated && result.confirmation.status !== "pending_confirmation") {
        return abierto(YA_ESTABA, { uncertain: false, stale: false, otra: true });
      }
      olvidarVenta(draftKey);
      return;
    }

    const sinRespuesta = !result || result.code === "UNAVAILABLE";
    if (sinRespuesta) onSinRespuesta?.();
    if (sinRespuesta && yaSeSabia) return;
    decirQueNoSalio(draftKey, result?.error ?? SIN_RESULTADO, {
      uncertain: sinRespuesta || (result.code !== "INVALID_INPUT" && (uncertain || !result.code)),
      stale: result?.code === "PRICE_CHANGED",
    });
  }

  return (
    <section aria-labelledby="sale-form-title" className={styles.panel}>
      <div className={styles.header}>
        <h3 id="sale-form-title" ref={titulo} tabIndex={-1} className={styles.heading}>Confirmar venta</h3>
        <button
          type="button"
          aria-label="Cerrar confirmación"
          onClick={onClose}
          className={styles.close}
        >
          <X size={18} aria-hidden />
        </button>
      </div>

      {aviso && (
        <p role="alert" className={styles.error}>{aviso}</p>
      )}
      {stale && (
        <button type="button" className={styles.refresh} onClick={() => {
          drafts.delete(draftKey);
          onProductRefresh?.();
          onClose();
        }}>Cerrar y actualizar producto</button>
      )}
      {anterior && <p className={styles.guidance}>Pusimos los datos de la venta que venció. Revísalos antes de enviar.</p>}

      <form onSubmit={handleSubmit} aria-label="Datos de la venta" className={styles.form}>
        <fieldset disabled={loading || uncertain || stale} className={styles.fields}>
          <div className={styles.product}>
            <div className={styles.thumbnail} aria-hidden>
              {product?.imagen_principal && !imageFailed ? (
                // Product media may be a video; use its existing poster convention.
                // eslint-disable-next-line @next/next/no-img-element
                <img src={posterUrl(product.imagen_principal)} alt="" onError={() => setImageFailed(true)} />
              ) : <Package size={24} />}
            </div>
            <div className={styles.productInfo}>
              {product && (
                <details className={styles.productName}>
                  <summary aria-label={"Ver nombre completo: " + product.titulo}>
                    <span>{product.titulo}</span>
                    <ChevronDown size={14} aria-hidden />
                  </summary>
                </details>
              )}
              {quote.fixed ? (
                <output aria-label="Total de la venta" aria-live="polite" className={styles.price}>
                  <strong>{fixedTotal === null ? "—" : importeVenta(fixedTotal)}</strong>
                  <span> MXN total</span>
                </output>
              ) : <>
                <label htmlFor="sale-price" className={styles.label}>Total acordado (MXN)</label>
                <input
                  id="sale-price"
                  aria-label="Total acordado (MXN)"
                  type="number"
                  inputMode="decimal"
                  value={precio}
                  onChange={(e) => setPrecio(e.target.value)}
                  required
                  min={0.01}
                  max={99_999_999}
                  step="0.01"
                  placeholder="0.00"
                  className={styles.input}
                />
              </>}
            </div>
          </div>
          <div className={styles.quantityField}>
            <label htmlFor="sale-quantity" className={styles.label}>
              <span aria-hidden>Cant.</span><span className="sr-only">Cantidad</span>
            </label>
            <input
              id="sale-quantity"
              aria-label="Cantidad"
              type="number"
              inputMode="numeric"
              value={cantidad}
              onChange={(e) => setCantidad(e.target.value)}
              required
              min={1}
              max={9999}
              step={1}
              className={styles.quantity}
            />
          </div>
          <div className={styles.notesField}>
            <label htmlFor="sale-notes" className={styles.label}>
              Notas (opcional)
            </label>
            <input
              id="sale-notes"
              type="text"
              value={notas}
              onChange={(e) => setNotas(e.target.value)}
              placeholder="Notas…"
              maxLength={1000}
              className={styles.input}
            />
          </div>
        </fieldset>
        {invalidTotal && <p role="status" className={styles.guidance}>
          Revisa la cantidad y el precio del producto. El total debe ser mayor a cero y no superar $99,999,999 MXN.
        </p>}
        <p id="sale-form-guidance" className={styles.guidance}>
          {!vende ? "Tras recibir. El vendedor confirmará la entrega."
            // Con la venta ya cerrada no hay como pagarla con tarjeta: va antes de entregar.
            : cobraConTarjeta ? "Antes de entregar, por si el comprador paga con tarjeta. Si no, confirmará la recepción."
              : "Tras entregar. El comprador confirmará la recepción."}
        </p>
        <button
          type="submit"
          data-interaccion-control="enviar_propuesta_venta"
          aria-describedby="sale-form-guidance"
          disabled={loading || !eligible || stale || invalidTotal}
          className={styles.submit}
        >
          <Send size={20} aria-hidden />
          {loading ? "Enviando..." : "Confirmar venta"}
        </button>
      </form>
    </section>
  );
}
