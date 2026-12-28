import Link from "next/link";
import { ShieldCheck } from "lucide-react";

export function TrustCallout() {
  return (
    <Link
      href="/centro-de-ayuda#seguridad"
      className="flex items-start gap-3 rounded-[var(--r-lg)] product-card-custom p-3 product-card-text"
    >
      <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
      <span className="text-xs leading-relaxed">
        Confirmación mutua: VICINO solo conecta. El pago y la entrega se
        acuerdan en persona.{" "}
        <span className="font-semibold underline underline-offset-2">
          Cómo comprar con seguridad
        </span>
      </span>
    </Link>
  );
}
