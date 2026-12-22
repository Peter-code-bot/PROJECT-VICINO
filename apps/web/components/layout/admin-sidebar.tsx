"use client";

import { TabBar, type TabBarItem } from "glisse";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ComponentProps } from "react";
import { LayoutDashboard, ChartNoAxesColumnIncreasing, Users, ShieldCheck, AlertTriangle, Flag, Settings, ChevronRight, CreditCard, MessageCircle, MessagesSquare } from "lucide-react";
import { cn } from "@/lib/utils";
import { pagosHabilitado } from "@/lib/pagos/flag";
import { BANDEJA_META_ACTIVA } from "@/lib/redes/bandera";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";

const NAV_ITEMS_BASE = [
  { href: "/admin", label: "Panel", icon: LayoutDashboard, exact: true },
  { href: "/admin/estadisticas", label: "Estadísticas", corto: "Datos", icon: ChartNoAxesColumnIncreasing },
  { href: "/admin/users", label: "Usuarios", icon: Users },
  { href: "/admin/verifications", label: "Verificaciones", corto: "Verificar", icon: ShieldCheck },
  { href: "/admin/comunidades", label: "Comunidades", corto: "Comunidad", icon: Users },
  { href: "/admin/disputes", label: "Disputas", icon: AlertTriangle },
  { href: "/admin/moderation", label: "Moderación", corto: "Moderar", icon: Flag },
  // Conectar a un negocio sus cuentas de otras redes (piloto de la bandeja). Una
  // sola entrada, porque en la barra del telefono no caben mas: las dos paginas se
  // enlazan entre si (app/admin/whatsapp/pestanas-de-redes.tsx).
  ...(BANDEJA_META_ACTIVA
    ? [{ href: "/admin/redes", label: "Otras redes", corto: "Redes", icon: MessagesSquare, tambien: "/admin/whatsapp" }]
    : BANDEJA_WHATSAPP_ACTIVA
      ? [{ href: "/admin/whatsapp", label: "WhatsApp", icon: MessageCircle }]
      : []),
] as const;

// Pago al recibir: la entrada sale con la bandera. La pagina sigue abierta por
// URL con la bandera apagada, para resolver las ordenes que queden vivas.
const NAV_ITEMS = pagosHabilitado()
  ? [...NAV_ITEMS_BASE, { href: "/admin/pagos", label: "Pagos", icon: CreditCard } as const]
  : NAV_ITEMS_BASE;

function EnlaceAdmin({ href, ...props }: ComponentProps<"a"> & { href: string }) {
  const item = NAV_ITEMS.find((item) => item.href === href);
  return <Link {...props} href={href} aria-label={item?.label} prefetch={false} />;
}

export function AdminSidebar({ esAdmin = false }: { esAdmin?: boolean }) {
  const pathname = usePathname();
  const itemsVisibles = esAdmin
    ? NAV_ITEMS
    : NAV_ITEMS.filter((item) => item.href === "/admin/moderation");
  const activo =
    itemsVisibles.find(
      (item) =>
        pathname === item.href ||
        (item.href !== "/admin" && pathname.startsWith(`${item.href}/`)) ||
        ("tambien" in item && pathname === item.tambien),
    )?.href ?? null;
  const pestanas: TabBarItem[] = itemsVisibles.map((item) => {
    const Icon = item.icon;
    return {
      href: item.href,
      value: item.href,
      label: "corto" in item ? <><span className="hidden min-[480px]:inline">{item.label}</span><span className="min-[480px]:hidden">{item.corto}</span></> : item.label,
      icon: <Icon aria-hidden="true" />,
    };
  });

  return (
    <>
      {/* Desktop sidebar */}
      <nav aria-label="Administración" className="hidden flex-col gap-1.5 md:flex">
        {itemsVisibles.map((item) => {
          const { href, label, icon: Icon } = item;
          const isActive = activo === href;
          return (
            <Link
              key={href}
              href={href}
              aria-current={isActive ? "page" : undefined}
              prefetch={false}
              className={cn(
                "group relative flex items-center justify-between overflow-hidden rounded-xl px-3.5 py-2.5 text-sm font-medium transition-all duration-200",
                isActive
                  ? "bg-[color:var(--brand-tint-strong)] font-semibold text-[color:var(--brand-hi)] shadow-[inset_0_0_0_1px_var(--brand-tint-strong)]"
                  : "text-[color:var(--fg-muted)] hover:bg-[color:var(--bg-elev-2)] hover:text-[color:var(--fg)]"
              )}
            >
              {isActive && (
                <div className="absolute left-0 top-0 bottom-0 w-1 rounded-r-md bg-[color:var(--brand)]" />
              )}
              <div className="flex items-center gap-3">
                <Icon className="h-4 w-4 transition-transform group-hover:scale-110" />
                {label}
              </div>
              {isActive && (
                <ChevronRight className="h-4 w-4 opacity-60" />
              )}
            </Link>
          );
        })}
        <div className="mt-4 pt-4 shadow-[inset_0_1px_0_0_var(--border)]">
          <Link
            href="/configuracion"
            className="flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium text-[color:var(--fg-muted)] transition-colors hover:bg-[color:var(--bg-elev-2)] hover:text-[color:var(--fg)]"
          >
            <Settings className="h-4 w-4" />
            Configuración
          </Link>
        </div>
      </nav>

      <nav aria-label="Administración" className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+12px)] z-50 flex justify-center md:hidden">
        <TabBar items={pestanas} value={activo} link={EnlaceAdmin} role={undefined} className="barra-vidrio barra-vidrio-admin pointer-events-auto" />
      </nav>
    </>
  );
}
