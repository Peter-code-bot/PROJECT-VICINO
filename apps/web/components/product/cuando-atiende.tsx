import { CalendarClock } from "lucide-react";
import { textoDeAtencion } from "@/lib/citas/dias-de-atencion";
import type { ProductDetailProduct } from "./types";

/** Qué días y a qué horas da citas: «Atiende de lunes a viernes, de 9 a 18 h». */
export function CuandoAtiende({ product }: { product: ProductDetailProduct }) {
  // Sin valor, los días no se pudieron leer: no se dice «todos los días» sin saberlo.
  if (!product.allow_appointments || product.appointment_days === undefined) return null;
  const texto = textoDeAtencion(product.appointment_days, {
    empieza: product.appointment_start_time, termina: product.appointment_end_time,
  });
  if (!texto) return null;
  return (
    <p className="flex items-start gap-2 px-1 text-sm text-fg">
      <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-fg-muted" aria-hidden />
      {texto}
    </p>
  );
}
