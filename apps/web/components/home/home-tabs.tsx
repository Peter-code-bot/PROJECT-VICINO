import { cn } from "@/lib/utils";
import { HapticLink } from "@/components/shared/haptic-link";
import { HomeTabsFila } from "./home-tabs-fila";

export type HomeFeed = "parati" | "following" | "solicitudes" | "comunidades";

export interface HomeTabsProps {
  active: HomeFeed;
  /** Al tocar una pestaña, antes de navegar. */
  onSelect?: (feed: HomeFeed) => void;
}

const TABS: Array<{ id: HomeFeed; href: string; label: string; brand?: boolean }> = [
  { id: "parati", href: "/", label: "Para ti" },
  { id: "following", href: "/?feed=following", label: "Siguiendo" },
  { id: "solicitudes", href: "/?feed=solicitudes", label: "Solicitudes", brand: true },
  { id: "comunidades", href: "/?feed=comunidades", label: "Comunidades" },
];

export function HomeTabs({ active, onSelect }: HomeTabsProps) {
  return (
    // overflow-x-auto obligatorio (decision 2): a 19 px extrabold con gap-4
    // los cuatro tabs miden ~460 px, mas que los 375 de un telefono. El
    // scroll horizontal es de ESTA fila, nunca del body. HomeTabsFila (cliente)
    // trae a la vista el tab activo y funde el borde derecho mientras quede
    // contenido fuera; este componente sigue siendo de servidor.
    <HomeTabsFila activeId={active}>
      <div className="flex w-max items-baseline gap-4 pr-4">
        {TABS.map((tab) => {
          const isActive = active === tab.id;
          return (
            <HapticLink
              key={tab.id}
              href={tab.href}
              haptic="selection"
              onClick={onSelect && (() => onSelect(tab.id))}
              aria-current={isActive ? "page" : undefined}
              data-interaccion={active === "parati" && tab.id === "following" ? "inicio_ir_siguiendo"
                : active === "following" && tab.id === "parati" ? "siguiendo_ir_inicio" : undefined}
              data-interaccion-control={active === "parati" && tab.id === "solicitudes" ? "ir_solicitudes"
                : active === "parati" && tab.id === "comunidades" ? "ir_comunidades" : undefined}
              className={cn(
                "shrink-0 whitespace-nowrap font-heading text-[19px] font-extrabold tracking-tight transition-colors",
                tab.brand
                  ? isActive
                    ? "text-brand-texto"
                    : "text-[color:var(--brand)]/70 hover:text-[color:var(--brand)]/90 dark:text-brand-hi/80 dark:hover:text-brand-hi"
                  : isActive
                    ? "text-[color:var(--fg)]"
                    : "text-[color:var(--fg)]/55 hover:text-[color:var(--fg)]/80",
              )}
            >
              {tab.label}
            </HapticLink>
          );
        })}
      </div>
    </HomeTabsFila>
  );
}
