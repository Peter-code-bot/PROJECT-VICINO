"use client";

import { FilaRecordada } from "@/components/shared/fila-recordada";
import { RequestCard, type RequestCardPreviewData } from "./request-card";
import { groupRequestRows } from "@/lib/solicitudes/request-rows";

export function RequestCarousel<T extends RequestCardPreviewData>({ requests, category, onNavigate, scope, accion }: {
  requests: T[];
  category?: { slug: string; nombre: string };
  onNavigate?: () => void;
  scope?: string;
  accion?: string;
}) {
  const clave = `request-carousel:${scope ?? requests.map(request => request.id).join(",")}:${category?.slug ?? "all"}`;
  return <FilaRecordada clave={clave}>
    {requests.map(request => <div key={request.id} className="w-(--tarjeta-en-fila) shrink-0"><RequestCard data={request} category={category} accion={accion} onNavigate={onNavigate} /></div>)}
  </FilaRecordada>;
}

export function RequestRows<T extends RequestCardPreviewData>({ requests, onViewMore }: {
  requests: T[];
  onViewMore?: (category: { slug: string; nombre: string } | null) => void;
}) {
  return <div className="space-y-6">{groupRequestRows(requests).map(row => <section key={row.category?.slug ?? "recientes"}>
    <div className="mb-3 flex items-center justify-between gap-3">
      <h2 className="font-heading text-base font-bold text-fg">{row.category?.nombre ?? "Recientes"}</h2>
      {onViewMore && <button type="button" className="min-h-10 px-2 text-sm font-medium text-fg underline underline-offset-4" onClick={() => onViewMore(row.category)}>Ver más<span className="sr-only"> {row.category?.nombre ?? "solicitudes recientes"}</span></button>}
    </div>
    <RequestCarousel requests={row.requests} category={row.category ?? undefined} />
  </section>)}</div>;
}
