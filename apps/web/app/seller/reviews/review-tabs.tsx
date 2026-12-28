"use client";

import { publicProfileName } from "@vicino/shared";

import { useState } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { FotosDeResena } from "@/components/shared/fotos-de-resena";
import { RatingStars } from "@/components/shared/rating-stars";
import { ReviewProductLink } from "@/components/shared/review-product-link";
import { formatDate } from "@vicino/shared";
import { tituloAcordado } from "@/lib/historial/titulo-acordado";
import type { Json } from "@/types/database.types";
import { RespondForm } from "./respond-form";

/** La venta que se calificó: trae el nombre con que se vendió. */
type Venta = { terms_snapshot: Json | null };
type Publicacion = { id: string; titulo: string; categoria: string; slug: string | null; imagen_principal: string | null; product_categories?: unknown };

/** La publicación de una reseña, con el nombre con que se vendió. */
function loVendido(publicacion: Publicacion | Publicacion[] | null, venta: Venta | Venta[] | null) {
  const product = Array.isArray(publicacion) ? publicacion[0] : publicacion;
  const titulo = tituloAcordado((Array.isArray(venta) ? venta[0] : venta)?.terms_snapshot);
  return { product: product ? { ...product, titulo: titulo ?? product.titulo } : null, titulo };
}

interface ReviewTabsProps {
  received: Array<{
    id: string;
    rating: number;
    comentario: string | null;
    fotos?: string[] | null;
    respuesta: string | null;
    respuesta_fecha: string | null;
    // created_at admite nulo (tiene DEFAULT now(), asi que en la practica nunca
    // lo es, pero el tipo no puede afirmar lo que la base no garantiza). Nulo
    // se pinta como nada: `new Date(null)` es la epoca, o sea que sin el guard
    // saldria un "1 ene 1970" con toda la pinta de fecha buena.
    created_at: string | null;
    profiles: { nombre: string } | { nombre: string }[] | null;
    products_services: Publicacion | Publicacion[] | null;
    sale_confirmations: Venta | Venta[] | null;
  }>;
  given: Array<{
    id: string;
    rating: number;
    comentario: string | null;
    fotos?: string[] | null;
    created_at: string | null;
    profiles: { nombre: string } | { nombre: string }[] | null;
    products_services: Publicacion | Publicacion[] | null;
    sale_confirmations: Venta | Venta[] | null;
  }>;
  pending: Array<{
    id: string;
    product_id: string;
    /** Trae el nombre con que se vendió. */
    terms_snapshot: Json | null;
    products_services: { titulo: string } | { titulo: string }[] | null;
    buyer: { nombre: string } | { nombre: string }[] | null;
  }>;
  currentUserId: string;
}

export function ReviewTabs({ received, given, pending }: ReviewTabsProps) {
  const [tab, setTab] = useState<"received" | "given" | "pending">("received");

  const tabs = [
    { key: "received" as const, label: "Recibidas", count: received.length },
    { key: "given" as const, label: "Dejadas", count: given.length },
    { key: "pending" as const, label: "Pendientes", count: pending.length },
  ];

  return (
    <div className="space-y-4">
      <div className="flex gap-1 bg-[color:var(--sidebar-bg)] rounded-[var(--r-pill)] p-1 min-w-0">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={cn(
              "flex-1 min-w-0 inline-flex items-center justify-center gap-1 sm:gap-2 px-2 sm:px-4 py-1.5 sm:py-2 text-xs sm:text-sm font-medium transition-colors",
              tab === t.key
                ? "bg-[color:var(--fg)] text-[color:var(--bg)] rounded-[var(--r-pill)] font-semibold"
                : "text-[color:var(--fg-muted)] hover:text-[color:var(--fg)]"
            )}
          >
            <span className="truncate">{t.label}</span>
            <span className="bg-[color:var(--bg-elev-2)] text-[color:var(--fg-dim)] text-[10px] rounded-[var(--r-pill)] px-1.5 shrink-0">
              {t.count}
            </span>
          </button>
        ))}
      </div>

      {tab === "received" && (
        <div className="space-y-3">
          {received.length > 0 ? (
            received.map((r) => {
              const reviewer = Array.isArray(r.profiles) ? r.profiles[0] : r.profiles;
              return (
                <div key={r.id} className="rounded-[var(--r-xl)] bg-[color:var(--sidebar-bg)] p-4 space-y-2 overflow-hidden min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
                    <span className="font-medium text-sm truncate min-w-0 flex-1 basis-[8rem]">{publicProfileName(reviewer, "Usuario")}</span>
                    <RatingStars rating={r.rating} size="sm" />
                    <span className="text-xs text-[color:var(--fg-muted)] ml-auto shrink-0 whitespace-nowrap">{r.created_at ? new Date(r.created_at).toLocaleDateString('es-MX', {day: '2-digit', month: '2-digit', year: '2-digit', timeZone: 'America/Mexico_City'}) : null}</span>
                  </div>
                  {r.comentario && <p className="text-sm text-[color:var(--fg-muted)] break-words">{r.comentario}</p>}
                  <FotosDeResena fotos={r.fotos} />
                  <RespondForm reviewId={r.id} respuestaActual={r.respuesta} />
                  <div className="pt-2 border-t border-[color:var(--border)]">
                    <ReviewProductLink {...loVendido(r.products_services, r.sale_confirmations)} />
                  </div>
                </div>
              );
            })
          ) : (
            <div className="py-8 text-center text-sm text-[color:var(--fg-muted)]">
              <p>Sin reseñas recibidas</p>
              <p className="mt-1">Quien te compre podrá calificarte cuando confirmen una venta.</p>
            </div>
          )}
        </div>
      )}

      {tab === "given" && (
        <div className="space-y-3">
          {given.length > 0 ? (
            given.map((r) => {
              const reviewed = Array.isArray(r.profiles) ? r.profiles[0] : r.profiles;
              return (
                <div key={r.id} className="rounded-[var(--r-xl)] bg-[color:var(--sidebar-bg)] p-4 space-y-2 overflow-hidden min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
                    <span className="text-sm truncate min-w-0 flex-1 basis-[8rem]">Para: <strong>{publicProfileName(reviewed, "Usuario")}</strong></span>
                    <RatingStars rating={r.rating} size="sm" />
                    <span className="text-xs text-[color:var(--fg-muted)] ml-auto shrink-0 whitespace-nowrap">{r.created_at ? new Date(r.created_at).toLocaleDateString('es-MX', {day: '2-digit', month: '2-digit', year: '2-digit', timeZone: 'America/Mexico_City'}) : null}</span>
                  </div>
                  {r.comentario && <p className="text-sm text-[color:var(--fg-muted)] break-words">{r.comentario}</p>}
                  <FotosDeResena fotos={r.fotos} />
                  <div className="pt-2 border-t border-[color:var(--border)]">
                    <ReviewProductLink {...loVendido(r.products_services, r.sale_confirmations)} />
                  </div>
                </div>
              );
            })
          ) : (
            <p className="text-sm text-[color:var(--fg-muted)] py-8 text-center">Sin reseñas dejadas</p>
          )}
        </div>
      )}

      {tab === "pending" && (
        <div className="space-y-3">
          {pending.length > 0 ? (
            pending.map((s) => {
              const product = Array.isArray(s.products_services) ? s.products_services[0] : s.products_services;
              const buyer = Array.isArray(s.buyer) ? s.buyer[0] : s.buyer;
              return (
                <div key={s.id} className="rounded-[var(--r-xl)] bg-[color:var(--sidebar-bg)] p-4 flex items-center justify-between gap-3 overflow-hidden min-w-0">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-sm truncate">{tituloAcordado(s.terms_snapshot) ?? product?.titulo ?? "Producto"}</p>
                    <p className="text-xs text-[color:var(--fg-muted)] truncate">Comprador: {publicProfileName(buyer, "Usuario")}</p>
                  </div>
                  <Link
                    href={`/historial/review?sale=${s.id}&type=seller_to_buyer&product=${s.product_id}`}
                    className="text-xs font-medium text-[color:var(--fg)] hover:opacity-80 underline shrink-0 whitespace-nowrap"
                  >
                    Evaluar →
                  </Link>
                </div>
              );
            })
          ) : (
            <p className="text-sm text-[color:var(--fg-muted)] py-8 text-center">Sin reseñas pendientes</p>
          )}
        </div>
      )}
    </div>
  );
}
