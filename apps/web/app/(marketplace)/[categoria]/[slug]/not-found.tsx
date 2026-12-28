"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CATEGORIES } from "@vicino/shared";
import { clasesDeBoton } from "@/components/ui/button";

/**
 * Lo que ve quien abre el enlace de una publicación que ya no puede ver. El texto es
 * uno solo, sea cual sea el motivo: lo demás es asunto de quien la publicó.
 */
export default function PublicacionNoDisponible() {
  const segmento = usePathname()?.split("/")[1];
  const categoria = CATEGORIES.find(({ slug }) => slug === segmento);

  return (
    <div className="mx-auto max-w-md px-4 py-14 text-center">
      <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-[color:var(--brand-tint)] shadow-[inset_0_0_0_1px_var(--brand-tint-strong)]">
        <span aria-hidden="true" className="text-3xl">🔍</span>
      </div>
      <h1 className="font-heading text-lg font-semibold text-[color:var(--fg)]">Esta publicación ya no está disponible</h1>
      <p className="mt-1 text-sm text-[color:var(--fg-muted)]">Quizá ya se vendió o la quitaron. Busca otras parecidas.</p>
      <div className="mt-5 flex flex-wrap justify-center gap-3">
        <Link href={categoria ? `/buscar?category=${categoria.slug}` : "/buscar"} className={clasesDeBoton("primary", "lg")}>
          Buscar parecidas
        </Link>
        <Link href="/" className={clasesDeBoton("secondary", "lg")}>Volver al inicio</Link>
      </div>
    </div>
  );
}
