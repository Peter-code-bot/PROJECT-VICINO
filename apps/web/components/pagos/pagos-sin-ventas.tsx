"use client";

import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { leerOrdenes, type OrdenConReclamo } from "@/lib/pagos/leer-ordenes";
import { OrdenPagoCard } from "./orden-pago-card";

interface PagosSinVentasProps {
  chatId: string;
  userId: string;
  /** Cambia cuando el chat pide volver a leer los pagos. */
  vuelta: number;
  onCambio: () => void;
}

/**
 * Los pagos de un chat cuyas ventas no se pueden leer: un bloqueo o una cuenta
 * oculta cierran la conversacion, no el pago. Quien pago conserva su codigo, la
 * cancelacion y el reclamo, y quien vende puede teclear el codigo; la base no
 * mira el bloqueo en ninguna de esas acciones. Lo que no se ofrece es empezar a
 * pagar.
 */
export function PagosSinVentas({ chatId, userId, vuelta, onCambio }: PagosSinVentasProps) {
  const [pagos, setPagos] = useState<readonly OrdenConReclamo[]>([]);
  const caja = useRef<HTMLElement>(null);
  const hay = pagos.length > 0;

  useEffect(() => {
    let vigente = true;
    void leerOrdenes(createClient(), { chat: chatId }).then((leidos) => {
      // La mas nueva al final, como los mensajes.
      if (vigente && leidos) setPagos([...leidos].reverse());
    });
    return () => {
      vigente = false;
    };
  }, [chatId, vuelta]);

  // Llegan despues que los mensajes, con el chat ya abajo: se traen a la vista.
  useEffect(() => {
    if (hay) caja.current?.scrollIntoView({ block: "end" });
  }, [hay]);

  if (!hay) return null;
  return (
    <section ref={caja} aria-label="Pagos de esta conversación" className="w-full max-w-sm scroll-mb-20 space-y-2">
      <p className="text-sm text-fg-muted">Tus pagos de esta conversación siguen aquí.</p>
      {pagos.map(({ orden, reclamo }) => (
        <OrdenPagoCard
          key={orden.id}
          orden={orden}
          reclamo={reclamo}
          rol={orden.buyer_id === userId ? "comprador" : "vendedor"}
          chatId={chatId}
          userId={userId}
          chatCerrado
          onCambio={onCambio}
        />
      ))}
    </section>
  );
}
