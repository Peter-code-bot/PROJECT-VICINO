import { publicProfileName } from "@vicino/shared";
import { redirect } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { tituloAcordado } from "@/lib/historial/titulo-acordado";
import { formatPrice, formatDate } from "@vicino/shared";

export const metadata = { title: "Mis ventas" };

/** Las que caben en la lista. Se pide una más para saber si quedaron fuera. */
const TOPE = 50;

/** Qué falta para cerrar una venta pendiente. Con pago con tarjeta nadie la confirma: se cierra al cobrarse. */
function loQueFalta(venta: { modo_cobro: string; seller_confirmed: boolean | null }, pago: string | undefined): string {
  if (venta.modo_cobro === "protegido") {
    if (pago === "pendiente_pago") return "Falta que tu comprador pague con tarjeta.";
    if (pago === "autorizada") return "El banco ya apartó el monto. Falta el código de tu comprador.";
    return "Se paga con tarjeta: sigue el pago en el chat.";
  }
  return venta.seller_confirmed ? "Falta que confirme tu comprador." : "Falta que la confirmes: hazlo en el chat.";
}

export default async function VentasPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: encontradas } = await supabase
    .from("sale_confirmations")
    .select(
      `
      id, product_id, chat_id, precio_acordado, cantidad, status, seller_confirmed, modo_cobro, created_at, completed_at, terms_snapshot,
      products_services(titulo),
      buyer:profiles!buyer_id(nombre, es_vendedor, seller_type, nombre_negocio)
    `
    )
    .throwOnError()
    .eq("seller_id", user.id)
    .order("created_at", { ascending: false })
    .limit(TOPE + 1);
  const sales = encontradas?.slice(0, TOPE);

  // De una vez por todas, y solo si alguna se paga con tarjeta. Si no se puede leer, el renglón manda al chat.
  const conTarjeta = sales?.filter((s) => s.status === "pending_confirmation" && s.modo_cobro === "protegido").map((s) => s.id) ?? [];
  const { data: ordenes } = conTarjeta.length > 0
    ? await supabase.from("ordenes_pago").select("sale_confirmation_id, estado").in("sale_confirmation_id", conTarjeta)
    : { data: [] };
  const pagos = new Map(ordenes?.map((orden) => [orden.sale_confirmation_id, orden.estado]));

  // Check which sales have seller reviews
  const { data: myReviews } = await supabase
    .from("reviews")
    .select("sale_confirmation_id")
    .throwOnError()
    .eq("reviewer_id", user.id)
    .eq("review_type", "seller_to_buyer");

  const reviewedIds = new Set(myReviews?.map((r) => r.sale_confirmation_id) ?? []);

  const statusConfig: Record<string, { label: string; color: string }> = {
    pending_confirmation: {
      label: "Pendiente",
      color:
        "bg-orange-700 text-white rounded-[var(--r-pill)] text-[10px] sm:text-xs px-1.5 sm:px-2 py-0.5 font-medium",
    },
    completed: {
      label: "Completada",
      color:
        "bg-[color:var(--fg)] text-[color:var(--bg)] rounded-[var(--r-pill)] text-[10px] sm:text-xs px-1.5 sm:px-2 py-0.5 font-medium",
    },
    cancelled: {
      label: "Cancelada",
      color:
        "bg-[color:var(--danger)] text-white rounded-[var(--r-pill)] text-[10px] sm:text-xs px-1.5 sm:px-2 py-0.5 font-medium",
    },
    expired: {
      label: "Expirada",
      color:
        "bg-[color:var(--bg-elev-2)] text-[color:var(--fg-dim)] border border-[color:var(--border)] rounded-[var(--r-pill)] text-[10px] sm:text-xs px-1.5 sm:px-2 py-0.5 font-medium",
    },
  };

  return (
    <div className="space-y-6 min-w-0">
      <h1 className="text-xl font-bold truncate">Mis ventas</h1>

      {sales && sales.length > 0 ? (
        <div className="space-y-3">
          {sales.map((s) => {
            const product = Array.isArray(s.products_services) ? s.products_services[0] : s.products_services;
            const buyer = Array.isArray(s.buyer) ? s.buyer[0] : s.buyer;
            const status = statusConfig[s.status] ?? { label: s.status, color: "" };
            const canReview = s.status === "completed" && !reviewedIds.has(s.id);

            return (
              <div key={s.id} className="rounded-[var(--r-xl)] bg-[color:var(--sidebar-bg)] p-4 hover:opacity-90 transition-opacity flex flex-row items-center justify-between gap-3 overflow-hidden min-w-0">
                <div className="flex flex-col min-w-0 space-y-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-medium text-sm truncate">
                      {publicProfileName(buyer, "Usuario")}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-xs text-[color:var(--fg-muted)] flex-wrap">
                    {/* created_at admite NULL: sin fecha no se pinta nada. `new Date(null)`
                        no falla, coacciona a 0 y pintaria "01/01/70" como si fuera real. */}
                    {s.created_at && (
                      <span className="shrink-0">{new Date(s.created_at).toLocaleDateString('es-MX', {day: '2-digit', month: '2-digit', year: '2-digit', timeZone: 'America/Mexico_City'})}</span>
                    )}
                    <span className="truncate max-w-[120px] sm:max-w-[200px]">{tituloAcordado(s.terms_snapshot) ?? product?.titulo ?? "Producto"}</span>
                    {canReview && (
                      <Link
                        // product_id sale de la venta y no del embed: antes el select no
                        // traia products_services.id, el enlace salia con product= vacio
                        // y /historial/review redirigia a /historial (S08 H1).
                        href={`/historial/review?sale=${s.id}&type=seller_to_buyer&product=${s.product_id}`}
                        className="text-[color:var(--fg)] hover:opacity-80 underline shrink-0 py-1 font-medium"
                      >
                        Evaluar
                      </Link>
                    )}
                    {s.chat_id && (
                      <Link href={`/chat/${s.chat_id}`} className="text-[color:var(--fg)] hover:opacity-80 underline shrink-0 py-1 font-medium">
                        Abrir chat
                      </Link>
                    )}
                  </div>
                  {s.status === "pending_confirmation" && (
                    <p className="text-xs font-medium text-[color:var(--fg)]">
                      {loQueFalta(s, pagos.get(s.id))}
                    </p>
                  )}
                </div>
                <div className="flex flex-col items-end shrink-0 pl-2 space-y-1">
                  <span className={`shrink-0 ${status.color}`}>
                    {status.label}
                  </span>
                  <span className="font-semibold text-sm">
                    {formatPrice(s.precio_acordado)}
                    {/* precio_acordado es el total de la venta, no el precio por pieza. */}
                    {s.cantidad > 1 && ` total · ${s.cantidad} unidades`}
                  </span>
                </div>
              </div>
            );
          })}
          {encontradas && encontradas.length > TOPE && (
            <p className="text-center text-xs text-[color:var(--fg-muted)]">Aquí están tus {TOPE} ventas más recientes.</p>
          )}
        </div>
      ) : (
        <div className="text-center py-12 space-y-2">
          <p className="text-4xl">🤝</p>
          <p className="font-medium">Sin ventas aún</p>
          <p className="text-sm text-[color:var(--fg-muted)]">
            Cuando cierres un trato, toca «Confirmar venta» en el chat con tu comprador y aparecerá aquí.
          </p>
          <Link
            href="/chat"
            className="mt-2 inline-flex min-h-11 items-center justify-center rounded-[var(--r-pill)] bg-[color:var(--fg)] px-5 text-sm font-semibold text-[color:var(--bg)] transition-opacity hover:opacity-90"
          >
            Ir a mis chats
          </Link>
        </div>
      )}
    </div>
  );
}
