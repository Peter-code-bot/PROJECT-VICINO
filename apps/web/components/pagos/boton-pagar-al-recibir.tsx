"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CreditCard, Loader2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { crearClientePagos } from "@/lib/pagos/cliente";
import { ENTREGA_COMPRADOR } from "@/lib/pagos/entrega";
import { mensajePagos, SIN_RESPUESTA } from "@/lib/pagos/errores";
import { rutaDePago } from "@/lib/pagos/acciones";
import { cn } from "@/lib/utils";

const control =
  "inline-flex min-h-12 items-center justify-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50";

/**
 * La oferta del comprador en la tarjeta de la venta. Crea la orden (o recibe la
 * que ya existia: `repetida`) y lleva a la pantalla de pago. Solo se pinta si
 * `pagos_puede_ofrecer` dijo que si; la funcion vuelve a comprobarlo todo.
 */
export function BotonPagarAlRecibir({ saleId, disabled, onCambio }: { saleId: string; disabled?: boolean; onCambio: () => void }) {
  const router = useRouter();
  const cliente = useMemo(() => crearClientePagos(createClient()), []);
  const [creando, setCreando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // El estado de React llega tarde para un doble toque: el ref corta el segundo.
  const enCurso = useRef(false);

  async function pagar() {
    if (enCurso.current) return;
    enCurso.current = true;
    setCreando(true);
    setError(null);
    const resultado = await cliente.crearOrden(saleId);
    enCurso.current = false;
    setCreando(false);
    if (!resultado.ok) {
      setError(mensajePagos(resultado.error));
      // Solo si ya hay una orden, o pudo quedar creada, vale la pena volver a
      // leer: refrescar por cualquier otro motivo puede quitar el boton y, con
      // el, este error.
      if (resultado.error === "venta_con_orden_viva" || resultado.error === SIN_RESPUESTA) onCambio();
      return;
    }
    onCambio();
    if (resultado.datos.estado === "pendiente_pago") router.push(rutaDePago(resultado.datos.ordenId));
  }

  return (
    <div className="space-y-2 rounded-xl border border-border bg-card-2 p-3">
      <button type="button" onClick={() => void pagar()} disabled={creando || disabled} className={cn(control, "w-full bg-brand text-white")}>
        {creando ? <Loader2 size={16} aria-hidden className="animate-spin" /> : <CreditCard size={16} aria-hidden />}
        Pagar al recibir
      </button>
      <p className="text-xs text-fg-muted">Tu banco aparta el monto. {ENTREGA_COMPRADOR}</p>
      <p className="text-xs text-fg-muted">Si usas tarjeta de débito, tu banco puede mostrarlo como cargo; se libera si no hay entrega.</p>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </div>
  );
}
