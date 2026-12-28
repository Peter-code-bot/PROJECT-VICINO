"use client";

import { publicProfileName } from "@vicino/shared";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { avisarTarde } from "@/lib/chat/avisar-tarde";
import type { ProductoActivoChat } from "@/lib/chat/producto-activo";
import type { CatalogoChat } from "@/lib/chat/catalogo-chat";
import { elegirProducto, leerCatalogo } from "@/lib/chat/producto-del-chat";

export function ChatProductSelector({ chatId, currentUserId, active, revisando = true, onSelected, onClose, onRefresh, onSinRespuesta }: {
  chatId: string;
  currentUserId: string;
  active: ProductoActivoChat;
  /** Después de un corte: todavía no se vuelve a leer cuál es el producto. */
  revisando?: boolean;
  /** Cambió, aunque el selector ya se haya cerrado. */
  onSelected: (next: ProductoActivoChat) => void;
  onClose?: () => void;
  onRefresh?: () => void;
  /** Se cortó. Devuelve si de verdad no se sabe si cambió: con otra revisión a la vista, ya se ve cuál quedó. */
  onSinRespuesta?: (revision: number) => boolean;
}) {
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState({ text: "", request: 0, sellerId: active.product?.creador_id });
  const [catalog, setCatalog] = useState<CatalogoChat | null>(null);
  const [selected, setSelected] = useState(active.product?.id ?? "");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  /** El que se mandó y no se sabe si quedó. */
  const [enDuda, setEnDuda] = useState<string | null>(null);
  const submitting = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let disposed = false;
    const lectura = new AbortController();
    void leerCatalogo({ chatId, query: search.text, sellerId: search.sellerId }, lectura).then(result => {
      if (disposed) return;
      if ("error" in result) { setCatalog(null); setError(result.error); return; }
      setCatalog(result);
    }).catch(() => { if (!disposed) { setCatalog(null); setError("No pudimos cargar los productos. Intenta de nuevo."); } })
      .finally(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; lectura.abort(); };
  }, [chatId, search]);

  const products = catalog?.data.filter(p => p.creador_id === catalog.sellerId && p.estatus === "disponible" && !p.is_hidden) ?? [];
  const choice = loading ? undefined : products.find(p => p.id === selected);
  const sellerName = (seller: NonNullable<typeof catalog>["sellers"][number]) => `${publicProfileName(seller)}${seller.id === currentUserId ? " · Tú" : ""}`;
  async function apply() {
    if (!choice || submitting.current) return;
    submitting.current = true;
    setSaving(true); setError(""); setEnDuda(null);
    // null: se cortó.
    const result = await elegirProducto({ chatId, productId: choice.id, expectedRevision: active.revision }).catch(() => null);
    submitting.current = false;
    if (mounted.current) setSaving(false);
    if (result && !("error" in result)) {
      onSelected(result.data);
      if (mounted.current) onClose?.();
      return;
    }
    if (!result || result.code === "UNAVAILABLE") {
      const noSeSabe = onSinRespuesta?.(active.revision) ?? true;
      if (mounted.current) setEnDuda(choice.id);
      // Aplicar el que ya estaba no cambia nada: ahí tampoco hay duda.
      else if (noSeSabe && choice.id !== active.product?.id) avisarTarde("No sabemos si el producto del chat cambió. Revisa cuál aparece antes de confirmar una venta.");
      return;
    }
    onRefresh?.();
    if (mounted.current) setError(result.error);
    else avisarTarde(`No se aplicó el producto que elegiste. ${result.error}`);
  }
  const aviso = error || (!enDuda ? "" : revisando
    ? "No sabemos si el producto cambió. Estamos revisando cuál quedó."
    : enDuda === active.product?.id ? "" : "El cambio no aparece guardado. Puedes aplicarlo otra vez.");
  return <section aria-label="Seleccionar producto de la conversación" className="max-h-[45vh] shrink-0 space-y-2 overflow-y-auto border-b border-border px-4 py-3 text-sm">
    <p className="text-xs text-muted-foreground">El producto seleccionado se comparte con la otra persona. Las confirmaciones existentes conservan su producto.</p>
    {catalog && catalog.sellers.length > 0 && <fieldset disabled={saving} className="space-y-2">
      <legend className="text-xs">Vendedor del producto</legend>
      <div className="flex flex-wrap gap-2">
        {catalog.sellers.map(seller => {
          const identity = <>{seller.foto && <Image src={seller.foto} alt="" width={28} height={28} className="rounded-full" />}<span className="min-w-0 [overflow-wrap:anywhere]">{sellerName(seller)}</span></>;
          return catalog.sellers.length === 1
            ? <p key={seller.id} className="flex min-h-12 items-center gap-2">{identity}</p>
            : <button key={seller.id} type="button" aria-pressed={(loading ? search.sellerId : catalog.sellerId) === seller.id}
              className="flex min-h-12 max-w-full items-center gap-2 rounded-full border border-border px-3 aria-pressed:border-brand aria-pressed:bg-brand-tint disabled:opacity-50"
              onClick={() => { setQuery(""); setSelected(""); setError(""); setLoading(true); setSearch(previous => ({ text: "", sellerId: seller.id, request: previous.request + 1 })); }}>{identity}</button>;
        })}
      </div>
    </fieldset>}
    <form className="flex gap-2" onSubmit={event => {
      event.preventDefault(); setLoading(true); setError("");
      setSearch(previous => ({ ...previous, sellerId: catalog?.sellerId ?? previous.sellerId, text: query.trim(), request: previous.request + 1 }));
    }}>
      <label className="flex-1 text-xs">Buscar producto
        <input value={query} disabled={!catalog?.sellerId || saving || loading} maxLength={100} onChange={event => setQuery(event.target.value)} className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2" />
      </label>
      <button type="submit" disabled={loading || saving || (!catalog?.sellerId && !error)} className="min-h-12 self-end rounded-lg border border-border px-3 disabled:opacity-50">{error ? "Reintentar" : "Buscar"}</button>
    </form>
    {aviso && <p role="alert" className="text-xs text-danger">{aviso}</p>}
    {loading ? <p role="status">Cargando productos…</p> : products.length ? <>
      <label className="block text-xs">Producto de la conversación
        <select value={choice ? selected : ""} disabled={saving} onChange={event => setSelected(event.target.value)} className="mt-1 min-h-12 w-full rounded-lg border border-border bg-background px-3">
          <option value="">Elige un producto</option>
          {products.map(p => <option key={p.id} value={p.id}>{p.titulo}</option>)}
        </select>
      </label>
      {products.length === 50 && <p className="text-xs text-muted-foreground">Mostramos hasta 50 resultados. Busca por nombre para encontrar otro producto.</p>}
      <button type="button" disabled={!choice || saving} onClick={() => void apply()} className="min-h-12 rounded-lg bg-brand px-4 text-white disabled:opacity-50">
        {saving ? "Guardando…" : "Aplicar producto"}
      </button>
    </> : !error && <p className="text-xs text-muted-foreground">{!catalog?.sellers.length ? "Ningún participante tiene productos disponibles." : !catalog.sellerId ? "Elige quién vende para ver sus productos." : "Este vendedor no tiene productos disponibles para esta búsqueda."}</p>}
  </section>;
}
