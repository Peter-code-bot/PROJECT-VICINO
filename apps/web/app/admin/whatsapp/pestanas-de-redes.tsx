import Link from "next/link";

import { BANDEJA_META_ACTIVA } from "@/lib/redes/bandera";
import { PANEL_DE_REDES_ACTIVO } from "@/lib/redes/bandera-lista";
import { cn } from "@/lib/utils";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";

const PAGINAS = [
  ["/admin/whatsapp", "WhatsApp"],
  // El mismo nombre que lleva la pagina.
  ["/admin/redes", BANDEJA_META_ACTIVA ? "Instagram y Messenger" : "Mis redes"],
] as const;

/** Las dos paginas comparten una entrada del menu (components/layout/admin-sidebar.tsx). */
export function PestanasDeRedes({ activa }: { activa: (typeof PAGINAS)[number][0] }) {
  if (!BANDEJA_WHATSAPP_ACTIVA || !PANEL_DE_REDES_ACTIVO) return null;
  return (
    <nav aria-label="Otras redes" className="flex gap-2">
      {PAGINAS.map(([href, nombre]) => (
        <Link
          key={href}
          href={href}
          prefetch={false}
          aria-current={href === activa ? "page" : undefined}
          className={cn(
            "inline-flex min-h-11 items-center rounded-xl px-4 text-sm font-medium transition-colors",
            href === activa
              ? "bg-[color:var(--brand-tint-strong)] text-brand-texto"
              : "text-[color:var(--fg-muted)] hover:bg-[color:var(--bg-elev-2)] hover:text-[color:var(--fg)]",
          )}
        >
          {nombre}
        </Link>
      ))}
    </nav>
  );
}
