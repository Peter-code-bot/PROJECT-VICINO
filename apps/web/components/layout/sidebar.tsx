"use client";

import { publicProfileName } from "@vicino/shared";

import { isTabRoute } from "@/lib/navigation/tab-routes";
import { isPublicationMapEnabled } from "@/lib/publication-map-feature";
import { marcarRestauracionPendiente } from "@/lib/navigation/restauracion-ui";
import { useState, type MouseEvent } from "react";
import { iconoDeCategoria } from "@/lib/categories/icons";
import Link from "@/components/auth/auth-link";
import { useMuroSesion } from "@/components/auth/muro-sesion";
import { UserAvatar } from "@/components/ui/user-avatar";
import { ThemeToggle } from "@/components/shared/theme-toggle";
import { usePathname, useRouter } from "next/navigation";
import { CATEGORIES } from "@vicino/shared";
import { cn } from "@/lib/utils";
import { useChatUnread } from "@/components/layout/chat-unread-provider";
import { useNotificationUnread } from "@/components/layout/notification-unread-provider";
import { CuentasEnBarra } from "@/components/layout/cuentas-en-barra";
import {
  Home,
  Search,
  Map,
  Grid3X3,
  PlusCircle,
  MessageCircle,
  Heart,
  Calendar,
  Bell,
  Store,
  ShieldAlert,
  Settings,
  LogIn,
  Trophy,
  ChevronDown,
  ChevronRight,
  type LucideIcon,
} from "lucide-react";

/**
 * Navegacion de PESTAÑA desde la barra lateral: marca la restauracion de
 * scroll ANTES de navegar y el enlace navega con `scroll={false}`, para que
 * SessionScroll coloque el scroll donde la persona lo dejo en vez de que Next
 * suba al inicio (ver lib/navigation/restauracion-ui.ts). Pulsar la pestaña
 * ya activa sube arriba, como en iOS, y no marca nada: no hay a donde volver.
 */
function alPulsarPestana(event: MouseEvent<HTMLAnchorElement>, href: string, active: boolean): void {
  // Con una tecla modificadora (ctrl/cmd/shift/alt) next/link deja al
  // navegador abrir otra pestaña y NO navega aqui. Una marca puesta en ese
  // caso se quedaria pendiente y la consumiria el siguiente enlace cualquiera
  // a esa ruta, que restauraria un scroll en vez de subir arriba. Mismo
  // criterio que isModifiedEvent en next/link.
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (active) window.scrollTo({ top: 0, behavior: "smooth" });
  else marcarRestauracionPendiente(href);
}

interface SidebarProps {
  user: { id: string } | null;
  profile: {
    nombre: string;
    foto: string | null;
    es_vendedor: boolean;
  } | null;
  isAdmin: boolean;
}

export function Sidebar({ user, profile, isAdmin }: SidebarProps) {
  const unreadChatMessages = useChatUnread();
  const { count: unreadNotifications } = useNotificationUnread();
  const pathname = usePathname();
  const router = useRouter();
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const { pedirSesion } = useMuroSesion();

  const isActive = (href: string, exact = false) =>
    exact ? pathname === href : pathname.startsWith(href);

  const productCategories = CATEGORIES.filter((c) => c.type === "producto" && !c.hidden_in_form);
  const serviceCategories = CATEGORIES.filter((c) => c.type === "servicio" && !c.hidden_in_form);
  const otherCategories = CATEGORIES.filter((c) => c.type === "otro" && !c.hidden_in_form);

  // La barra lateral se desplaza sola: `overscroll-contain` en los DOS
  // contenedores que desplazan (el aside y el nav de dentro). En WebKit, un
  // contenedor con overflow auto encadena el gesto al documento en cuanto
  // llega a un tope -- y tambien cuando su contenido no desborda, que es el
  // caso del aside en una pantalla alta de iPad: deslizar sobre los enlaces
  // movia la pagina de detras. Contener rompe la cadena en cada nivel.
  //
  // `touch-pan-y` NO se pone aqui: no impide el encadenado (eso lo gobierna
  // overscroll-behavior, no touch-action) y a cambio le quita al navegador el
  // pellizco para acercar sobre la barra, que en iPadOS es como se lee el
  // texto pequeno. Estorba mas de lo que ayuda.
  return (
    <aside className="shell-barra-lateral sticky top-0 h-screen w-64 shrink-0 flex-col overflow-y-auto overscroll-contain pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] bg-[color:var(--sidebar-bg)] shadow-[inset_-1px_0_0_0_var(--border)]">
      {/* Logo */}
      <div className="px-5 py-5">
        <Link href="/" className="group flex items-center gap-2.5">
          <div className="flex flex-col leading-none">
            <span className="font-heading text-2xl font-bold tracking-tight text-[color:var(--fg)]">VICINO</span>
            <span className="mt-1 text-[9px] font-semibold uppercase tracking-[0.18em] text-[color:var(--fg-dim)]">
              Confianza Local
            </span>
          </div>
        </Link>
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-3 py-3 space-y-0.5 overflow-y-auto overscroll-contain">
        {/* Main nav */}
        <NavItem href="/" icon={Home} label="Inicio" active={isActive("/", true)} />
        <NavItem href="/buscar" icon={Search} label="Buscar" active={isActive("/buscar")} />
        {isPublicationMapEnabled() && <NavItem href="/mapa" icon={Map} label="Mapa" active={isActive("/mapa")} />}
        <NavItem href="/rankings" icon={Trophy} label="Rankings" active={isActive("/rankings")} />

        {/* Categories expandable */}
        <button
          onClick={() => { if (pedirSesion("Inicia sesión para buscar categorías", "/buscar")) setCategoriesOpen(!categoriesOpen); }}
          className={cn(
            "flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-sm font-medium transition-colors",
            categoriesOpen
              ? "bg-[color:var(--bg-elev-2)] text-[color:var(--fg)]"
              : "text-[color:var(--fg)] hover:bg-[color:var(--bg-elev-2)]"
          )}
        >
          <span className="flex items-center gap-3">
            <Grid3X3 className="h-5 w-5" />
            Categorías
          </span>
          {categoriesOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        </button>

        {categoriesOpen && (
          <div className="ml-4 pl-4 border-l border-border/30 space-y-0.5 py-1">
            <p className="px-3 py-1 text-[10px] font-bold uppercase tracking-[0.12em] text-brand-texto">Productos</p>
            {productCategories.map((cat) => {
              const Icon = iconoDeCategoria(cat.slug);
              return (
                <Link key={cat.slug} href={`/buscar?category=${cat.slug}`}
                  className="flex items-center gap-2.5 rounded-lg px-3 py-1.5 text-xs text-[color:var(--fg)] transition-colors hover:bg-[color:var(--bg-elev-2)]">
                  <Icon className="h-3.5 w-3.5" />
                  {cat.name}
                </Link>
              );
            })}
            <p className="mt-2 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.12em] text-brand-texto">Servicios</p>
            {serviceCategories.map((cat) => {
              const Icon = iconoDeCategoria(cat.slug);
              return (
                <Link key={cat.slug} href={`/buscar?category=${cat.slug}`}
                  className="flex items-center gap-2.5 rounded-lg px-3 py-1.5 text-xs text-[color:var(--fg)] transition-colors hover:bg-[color:var(--bg-elev-2)]">
                  <Icon className="h-3.5 w-3.5" />
                  {cat.name}
                </Link>
              );
            })}
            {otherCategories.map((cat) => {
              const Icon = iconoDeCategoria(cat.slug);
              return (
                <Link key={cat.slug} href={`/buscar?category=${cat.slug}`}
                  className="flex items-center gap-2.5 rounded-lg px-3 py-1.5 text-xs text-[color:var(--fg)] transition-colors hover:bg-[color:var(--bg-elev-2)]">
                  <Icon className="h-3.5 w-3.5" />
                  {cat.name}
                </Link>
              );
            })}
          </div>
        )}

        {/* Auth-required items */}
        {user ? (
          <>
            {profile?.es_vendedor && (
              <NavItem href="/vender" icon={PlusCircle} label="Vender" active={isActive("/vender")} highlight />
            )}
            <NavItem href="/chat" icon={MessageCircle} label="Chat" active={isActive("/chat")} badge={unreadChatMessages} />
            <NavItem href="/favoritos" icon={Heart} label="Favoritos" active={isActive("/favoritos")} />
            <NavItem href="/citas" icon={Calendar} label="Mis citas" active={isActive("/citas")} />
            <NavItem href="/notificaciones" icon={Bell} label="Notificaciones" active={isActive("/notificaciones")} badge={unreadNotifications} />

            {/* Profile */}
            <Link
              href="/perfil"
              prefetch={false}
              data-tab-prefetch="true"
              scroll={false}
              onClick={(event) => alPulsarPestana(event, "/perfil", isActive("/perfil"))}
              className={cn(
                "flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors",
                isActive("/perfil")
                  ? "category-tile-selected"
                  : "text-[color:var(--fg)] hover:bg-[color:var(--bg-elev-2)]"
              )}
            >
              <UserAvatar src={profile?.foto} name={publicProfileName(profile, "?")} size="xs" />
              <span className="truncate">{publicProfileName(profile, "Mi Perfil")}</span>
            </Link>
            <CuentasEnBarra userId={user.id} />

            {profile?.es_vendedor && (
              <NavItem href="/seller" icon={Store} label="Mi Tienda" active={isActive("/seller")} />
            )}
            {isAdmin && (
              <NavItem href="/admin" icon={ShieldAlert} label="Admin" active={isActive("/admin")} />
            )}

            <ThemeToggle />

            <NavItem href="/configuracion" icon={Settings} label="Configuración" active={isActive("/configuracion")} />
          </>
        ) : (
          <>
            <NavItem href="/vender" icon={PlusCircle} label="Vender" active={false} disabled />
            <NavItem href="/chat" icon={MessageCircle} label="Chat" active={false} disabled />
            <NavItem href="/favoritos" icon={Heart} label="Favoritos" active={false} disabled />

            <Link
              // Conserva la pagina actual. Antes era "/login" pelado: quien
              // pulsaba desde una publicacion iniciaba sesion y aterrizaba en la
              // portada, sin la publicacion. Lo destapo la prueba E2E nueva.
              href={`/login?next=${encodeURIComponent(pathname)}`}
              className="inline-flex items-center gap-3 rounded-xl bg-[color:var(--brand)] px-3 py-2.5 text-sm font-semibold text-white shadow-[var(--shadow-glow)] transition-all hover:bg-[color:var(--brand-dark)]"
            >
              <LogIn className="h-5 w-5" />
              Iniciar sesión
            </Link>
          </>
        )}
      </nav>
    </aside>
  );
}

function NavItem({
  href,
  icon: Icon,
  label,
  active,
  highlight,
  badge,
  disabled,
}: {
  href: string;
  icon: LucideIcon;
  label: string;
  active: boolean;
  highlight?: boolean;
  badge?: number;
  disabled?: boolean;
}) {
  // Sin sesion, estos items NO se apagan: llevan a identificarse y vuelven
  // aqui. Antes eran un <span> gris con un title, o sea un callejon sin
  // salida: la regla de producto que pidio Alejandro es que cualquier
  // interaccion mande a inicio de sesion o registro, y un texto que no se
  // puede pulsar no manda a ningun sitio. Las otras siete puertas del
  // middleware ya hacen exactamente esto.
  if (disabled) {
    return (
      <Link
        href={`/login?next=${encodeURIComponent(href)}`}
        className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-[color:var(--fg-dim)] transition-colors hover:bg-[color:var(--bg-elev-2)] hover:text-[color:var(--fg)]"
        title="Inicia sesión para usar esta función"
      >
        <Icon className="h-5 w-5" />
        {label}
      </Link>
    );
  }

  const pestana = isTabRoute(href);
  return (
    <Link
      href={href}
      prefetch={pestana ? false : undefined}
      data-tab-prefetch={pestana ? "true" : undefined}
      // Solo las pestañas restauran su scroll (ver alPulsarPestana). El resto
      // conserva el scroll al inicio de Next: `undefined` es su valor por
      // defecto, no un "false" disfrazado.
      scroll={pestana ? false : undefined}
      onClick={pestana ? (event) => alPulsarPestana(event, href, active) : undefined}
      className={cn(
        "relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors",
        active
          ? "category-tile-selected font-semibold"
          : highlight
            ? "text-brand-texto hover:bg-[color:var(--brand-tint)]"
            : "text-[color:var(--fg)] hover:bg-[color:var(--bg-elev-2)]"
      )}
    >
      <Icon className="h-5 w-5" />
      {label}
      {badge && badge > 0 ? (
        <span className="ml-auto inline-flex min-w-[18px] items-center justify-center rounded-full bg-[color:var(--brand)] px-1.5 py-0.5 text-center text-[10px] font-bold leading-none text-white shadow-[0_0_0_2px_var(--bg-elev-1)]">
          {badge > 99 ? "99+" : badge}
        </span>
      ) : null}
    </Link>
  );
}
