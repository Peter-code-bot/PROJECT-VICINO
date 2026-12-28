"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard,
  Package,
  Handshake,
  MessageCircle,
  Calendar,
  Store,
  Star,
  BarChart3,
  ShieldCheck,
  Stamp,
  Settings,
  ChevronRight,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

export interface SellerNavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  exact?: boolean;
}

export const SELLER_NAV_ITEMS: readonly SellerNavItem[] = [
  { href: "/seller", label: "Resumen", icon: LayoutDashboard, exact: true },
  { href: "/seller/listings", label: "Publicaciones", icon: Package },
  { href: "/seller/ventas", label: "Ventas", icon: Handshake },
  { href: "/chat", label: "Mensajes", icon: MessageCircle },
  { href: "/citas", label: "Citas", icon: Calendar },
  { href: "/seller/reviews", label: "Reseñas", icon: Star },
  { href: "/seller/analytics", label: "Estadísticas", icon: BarChart3 },
  { href: "/seller/verificacion", label: "Verificación", icon: ShieldCheck },
  { href: "/seller/lealtad", label: "Lealtad", icon: Stamp },
  // La bandeja de WhatsApp ya no tiene entrada propia aqui: sus
  // conversaciones salen en /chat, junto a los demas chats y con su etiqueta.
  // Cupones se esconde del panel, NO se borra.
  //
  // Antes de esconderla se reviso la tabla `coupons` en produccion (5-sep-2026;
  // el conteo esta en Notion): esconder la entrada no borra ni migra nada, asi
  // que un cupon que ya existiera sigue intacto.
  //
  // Se esconde solo el punto de entrada y a proposito: la ruta /seller/cupones,
  // sus server actions y la tabla siguen exactamente donde estaban, y el
  // detalle de producto sigue leyendo y pintando cupones si algun dia hay
  // filas. Volver a encenderlo es descomentar esta linea y su icono `Tag` en el
  // import de arriba — no reconstruir la feature.
  // { href: "/seller/cupones", label: "Cupones", icon: Tag },
] as const;

const SELLER_SETTINGS_ITEM: SellerNavItem = {
  href: "/configuracion",
  label: "Configuración",
  icon: Settings,
};

/** Lo que va al pie del menú: salir a ver la tienda como la ven los demás, y la configuración. */
export function enlacesAlPie(vendedorId: string): SellerNavItem[] {
  return [{ href: `/vendedor/${vendedorId}`, label: "Ver mi tienda", icon: Store }, SELLER_SETTINGS_ITEM];
}

export function isSellerNavItemActive(item: SellerNavItem, pathname: string): boolean {
  return item.exact ? pathname === item.href : pathname.startsWith(item.href);
}

export function SellerSidebar({ vendedorId }: { vendedorId: string }) {
  const pathname = usePathname();

  return (
    <nav className="flex flex-col gap-1.5">
      {SELLER_NAV_ITEMS.map((item) => {
        const { href, label, icon: Icon } = item;
        const active = isSellerNavItemActive(item, pathname);
        return (
          <Link
            key={href}
            href={href}
            className={cn(
              "group relative flex items-center justify-between overflow-hidden rounded-full px-4 py-2.5 text-sm font-medium transition-all duration-200",
              active
                ? "bg-gradient-to-r from-[#EAF5EF] to-[#DDF0E6] dark:from-emerald-950/50 dark:to-emerald-900/30 shadow-[0_6px_20px_rgba(46,135,115,0.25),0_2px_4px_rgba(0,0,0,0.06)] text-foreground font-semibold"
                : "text-[color:var(--fg-muted)] hover:bg-[color:var(--sidebar-bg)] hover:text-[color:var(--fg)]"
            )}
          >
            <div className="flex items-center gap-3">
              <Icon className={cn("h-4 w-4 transition-transform group-hover:scale-110", active ? "text-emerald-700 dark:text-emerald-400" : "")} />
              {label}
            </div>
            {active && <ChevronRight className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />}
          </Link>
        );
      })}
      {/* Llevan fuera del panel: aqui nunca son la pantalla abierta. */}
      <div className="mt-4 flex flex-col gap-1.5 pt-4 shadow-[inset_0_1px_0_0_var(--border)]">
        {enlacesAlPie(vendedorId).map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            className="flex items-center gap-3 rounded-full px-4 py-2.5 text-sm font-medium text-[color:var(--fg-muted)] transition-all duration-200 hover:bg-[color:var(--sidebar-bg)] hover:text-[color:var(--fg)]"
          >
            <Icon className="h-4 w-4" />
            {label}
          </Link>
        ))}
      </div>
    </nav>
  );
}
