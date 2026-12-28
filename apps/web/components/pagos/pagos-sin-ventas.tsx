"use client";

import { useEffect, useState } from "react";
import { reintentoSolo } from "@/lib/net/reintento-solo";
import { createClient } from "@/lib/supabase/client";
import { pagosHabilitado } from "@/lib/pagos/flag";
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
 * pagar. Llegan despues que los mensajes: quien este en lo ultimo los ve, porque
 * la lista del chat sigue ahi al crecer (useSeguirLoUltimo).
 */
export function PagosSinVentas({ chatId, userId, vuelta, onCambio }: PagosSinVentasProps) {
  const [pagos, setPagos] = useState<readonly OrdenConReclamo[]>([]);

  useEffect(() => {
    let vigente = true;
    const leer = async () => {
      const leidos = await leerOrdenes(createClient(), { chat: chatId });
      if (!vigente) return;
      // La mas nueva al final, como los mensajes.
      if (leidos) setPagos([...leidos].reverse());
      // Con la bandera apagada casi ningun chat tiene pagos: se pregunta una vez.
      else if (pagosHabilitado()) reintento.fallo();
    };
    const reintento = reintentoSolo(() => void leer());
    void leer();
    return () => {
      vigente = false;
      reintento.parar();
    };
  }, [chatId, vuelta]);

  if (pagos.length === 0) return null;
  return (
    <section aria-label="Pagos de esta conversación" className="w-full max-w-sm space-y-2">
      <p className="text-sm text-fg-muted">Tus pagos de esta conversación siguen aquí.</p>
      {pagos.map(({ orden, reclamo, disputaDelBanco }) => (
        <OrdenPagoCard
          key={orden.id}
          orden={orden}
          reclamo={reclamo}
          disputaDelBanco={disputaDelBanco}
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
