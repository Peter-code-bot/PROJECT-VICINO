"use client";

import { createContext, useContext, type ComponentProps } from "react";
import { TabBar, type TabBarItem } from "glisse";
import Link from "@/components/auth/auth-link";
import { usePathname } from "next/navigation";
import { useChatUnread } from "@/components/layout/chat-unread-provider";
import { hapticLight } from "@/lib/haptics";
import { marcarRestauracionPendiente } from "@/lib/navigation/restauracion-ui";
import { CATEGORIES } from "@vicino/shared";
import { SellLink } from "./sell-link";
import {
  IconoBuscar,
  IconoBuscarActiva,
  IconoChat,
  IconoChatActiva,
  IconoInicio,
  IconoInicioActiva,
  IconoPerfil,
  IconoPerfilActiva,
  IconoVender,
  IconoVenderActiva,
} from "@/components/vidrio/iconos";

const NAV_ITEMS = [
  { href: "/", label: "Inicio", icono: IconoInicio, activa: IconoInicioActiva },
  { href: "/buscar", label: "Buscar", icono: IconoBuscar, activa: IconoBuscarActiva },
  { href: "/vender", label: "Vender", icono: IconoVender, activa: IconoVenderActiva },
  { href: "/chat", label: "Chat", icono: IconoChat, activa: IconoChatActiva },
  { href: "/perfil", label: "Perfil", icono: IconoPerfil, activa: IconoPerfilActiva },
] as const;

type ItemNav = (typeof NAV_ITEMS)[number];

const HREF_VENDER = "/vender";

// Slugs de categoria validos en URL. A nivel de modulo para no recrear
// el Set en cada render. Sin filtrar hidden_in_form: las ocultas
// tambien son slugs de URL validos.
const CATEGORY_SLUGS = new Set<string>(CATEGORIES.map((c) => c.slug));

/** Lo que cada pestaña necesita y glisse no le pasa: cual esta activa y el badge. */
const EstadoBarra = createContext<{ activo: string | null; unread: number }>({
  activo: null,
  unread: 0,
});

interface BottomNavProps {
  /**
   * Whether the current user has opted in to seller mode. When false, the
   * "Vender" item is hidden and the nav renders 4 items instead of 5.
   */
  isVendedor: boolean;
}

/**
 * Barra inferior del móvil: una sola cápsula de vidrio de glisse, centrada,
 * con las cinco pestañas en fila (spec Liquid Glass de Javier, 22-nov-2026).
 * Vender es una pestaña más, en medio, sin el botón verde elevado; la lente
 * de glisse se desliza entre pestañas y sigue el dedo al arrastrar.
 *
 * ESTE COMPONENTE ES PIEL. Lo que NO cambia, y hay que conservar al tocarlo:
 *   - `aria-current` y `aria-label` de cada ítem.
 *   - Los `id` (`nav-inicio`, `nav-buscar`…): el onboarding los busca POR ID
 *     para señalarlos, y la app iOS los pulsa por id.
 *   - `<nav aria-label="Navegación principal">` con los `a[id^="nav-"]`
 *     dentro, el badge como `span[aria-label$="sin leer"]` DENTRO del enlace
 *     de Chat: es el contrato con CromoNativo.swift, que oculta esta barra y
 *     dibuja la nativa leyendo justo eso.
 *   - La háptica al tocar.
 *   - Que la barra desaparezca dentro del detalle de un chat, en /perfil/editar y en /vender, donde el teclado
 *     y la caja de escribir necesitan el sitio, y dentro de la ficha de
 *     producto, donde manda el StickyCta.
 *   - `shell-barra-inferior`: en iPad horizontal y escritorio con puntero fino manda el Sidebar.
 *   - `scroll={false}` y la marca de restauracion en cada pestaña: sin
 *     ellas, volver a una pestaña pierde el scroll donde se dejo (ver
 *     lib/navigation/restauracion-ui.ts). Vender no es pestaña de ida y
 *     vuelta (abre el formulario) y no las lleva, como antes.
 */
export function BottomNav({ isVendedor }: BottomNavProps) {
  const pathname = usePathname();
  const unreadChatMessages = useChatUnread();

  const onChatDetail = /^\/chat\/[^/]+/.test(pathname);
  const onEditarPerfil = pathname === "/perfil/editar";
  const onVender = /^\/vender(\/|$)/.test(pathname);
  const segments = pathname.split("/").filter(Boolean);
  const onProductDetail =
    segments.length === 2 && CATEGORY_SLUGS.has(segments[0] ?? "");
  if (onChatDetail || onProductDetail || onEditarPerfil || onVender) return null;

  const esActivo = (href: string) =>
    href === "/" ? pathname === "/" : pathname.startsWith(href);

  // Quien no es vendedora ve cuatro pestañas: "Vender" no existe para ella.
  // NO se sustituye por "Empezar a vender": eso seria cambiar la navegacion, y
  // este cambio es de presentacion.
  const items = NAV_ITEMS.filter((i) => isVendedor || i.href !== HREF_VENDER);
  const activo = items.find((i) => esActivo(i.href))?.href ?? null;

  const pestanas: TabBarItem[] = items.map((item) => {
    const Icono = item.href === activo ? item.activa : item.icono;
    return { value: item.href, href: item.href, label: item.label, icon: <Icono /> };
  });

  return (
    <nav
      className="shell-barra-inferior fixed inset-x-0 z-50 justify-center"
      style={{ bottom: "calc(env(safe-area-inset-bottom) + 12px)" }}
      aria-label="Navegación principal"
    >
      <EstadoBarra.Provider value={{ activo, unread: unreadChatMessages }}>
        <TabBar
          items={pestanas}
          value={activo}
          link={EnlacePestana}
          className="barra-vidrio"
          // glisse marca la barra como role="navigation"; el landmark ya es
          // el <nav> de arriba, y dos anidados se anunciarian dos veces.
          role={undefined}
        />
      </EstadoBarra.Provider>
    </nav>
  );
}

/**
 * El enlace de cada pestaña. glisse lo dibuja con lo suyo (href, clase,
 * data-selected, aria-current) y aqui se le suma lo de VICINO: id,
 * aria-label, háptica, scroll y el badge de Chat.
 */
function EnlacePestana({ href, children, ...props }: ComponentProps<"a"> & { href: string }) {
  const { activo, unread } = useContext(EstadoBarra);
  const item: ItemNav | undefined = NAV_ITEMS.find((i) => i.href === href);
  if (!item) return null;
  const id = `nav-${item.label.toLowerCase()}`;

  if (item.href === HREF_VENDER) {
    // SellLink pone su propio href, prefetch y háptica.
    return (
      <SellLink {...props} id={id} aria-label={item.label}>
        {children}
      </SellLink>
    );
  }

  const esActiva = activo === item.href;
  return (
    <Link
      {...props}
      href={item.href}
      prefetch={false}
      data-tab-prefetch="true"
      // Navegacion de PESTAÑA: el scroll no lo pone Next, lo restaura
      // SessionScroll donde la persona lo dejo (ver
      // lib/navigation/restauracion-ui.ts). Con el scroll:true por defecto,
      // Next subia al inicio en cuanto llegaba el render y pisaba la
      // restauracion. La marca se pone ANTES de navegar.
      scroll={false}
      aria-label={item.label}
      id={id}
      onClick={(event) => {
        // glisse navega con un click() propio al soltar el dedo y cancela
        // (preventDefault) el click real que llega despues: ese no cuenta,
        // o la háptica sonaria dos veces.
        if (event.defaultPrevented) return;
        void hapticLight();
        // Tocar la pestaña ya activa sube arriba, como en iOS. No marca nada:
        // no hay a donde "volver".
        if (esActiva) window.scrollTo({ top: 0, behavior: "smooth" });
        else marcarRestauracionPendiente(item.href);
      }}
    >
      {children}
      {item.href === "/chat" && unread > 0 && (
        <span
          className="pointer-events-none absolute right-2 top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-bold leading-none text-white"
          aria-label={`${unread} mensajes sin leer`}
        >
          {unread > 99 ? "99+" : unread}
        </span>
      )}
    </Link>
  );
}
