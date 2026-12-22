import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { pagosHabilitado } from "@/lib/pagos/flag";
import { rutaDePago } from "@/lib/pagos/acciones";
import { rutaDeRegresoAlChat } from "@/lib/pagos/pantalla-pago";
import { PagarOrden } from "./pagar-orden";

export const metadata = { title: "Pagar al recibir", robots: { index: false, follow: false } };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Pantalla de pago de una orden de Pago al recibir (T-23). Solo existe con la
 * bandera encendida. Solo el comprador de una orden en `pendiente_pago` ve el
 * formulario; cualquier otro caso vuelve al chat de la venta. La funcion
 * `pagos-reserva` vuelve a comprobarlo todo al preparar el pago.
 */
export default async function PagarPage({
  params,
  searchParams,
}: {
  params: Promise<{ orden: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  if (!pagosHabilitado()) notFound();

  const { orden: ordenId } = await params;
  if (!UUID.test(ordenId)) notFound();

  // Al volver del banco, Stripe deja el secreto del pago en la direccion: se vuelve a entrar sin el, para que no
  // se quede en el historial. La pantalla no lo necesita: pregunta a la funcion como va el pago.
  if ((await searchParams).payment_intent_client_secret) redirect(rutaDePago(ordenId));

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(rutaDePago(ordenId))}`);

  // La RLS solo deja ver la orden a sus partes; las columnas son las del GRANT.
  const { data: orden, error } = await supabase
    .from("ordenes_pago")
    .select("id, buyer_id, chat_id, estado, monto_autorizado")
    .eq("id", ordenId)
    .maybeSingle();
  // No poder leerla no es que no exista: error.tsx deja reintentar y manda a los mensajes.
  if (error) throw new Error(`No se pudo leer la orden de pago (${error.code}).`);
  if (!orden) notFound();

  const chat = rutaDeRegresoAlChat(orden.chat_id);
  if (orden.buyer_id !== user.id || orden.estado !== "pendiente_pago") redirect(chat);

  return (
    <div className="mx-auto max-w-lg space-y-6 px-4 py-8 animate-fade-in-up">
      <div className="space-y-2">
        <Link href={chat} className="inline-flex min-h-12 items-center gap-1 text-sm text-[color:var(--fg-muted)]">
          <ChevronLeft className="h-4 w-4" aria-hidden />
          Volver al chat
        </Link>
        <h1 className="font-heading text-2xl font-bold text-[color:var(--fg)]">Pagar al recibir</h1>
      </div>
      <PagarOrden ordenId={orden.id} rutaChat={chat} montoCentavos={orden.monto_autorizado} />
    </div>
  );
}
