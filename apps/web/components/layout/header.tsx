"use client";

import { createContext, useContext, useEffect, useState, type ComponentProps } from "react";
import { usePathname } from "next/navigation";
import { TabBar, type TabBarItem } from "glisse";
import Link from "@/components/auth/auth-link";
import { publicProfileName } from "@vicino/shared";
import { cn } from "@/lib/utils";

import { AccountMenuDrawer } from "@/components/profile/account-menu-drawer";
import { useNotificationUnread } from "@/components/layout/notification-unread-provider";
import { IconoCampana, IconoDestellos, IconoMenu, IconoTrofeo } from "@/components/vidrio/iconos";

export interface HeaderProps {
  isAdmin?: boolean;
  user?: { id: string } | null;
  profile?: {
    nombre?: string | null;
    foto?: string | null;
    username?: string | null;
    es_vendedor?: boolean | null;
  } | null;
}

/** El menu de cuenta no es un destino: este href lo distingue de los enlaces. */
const HREF_MENU = "#menu-de-cuenta";

const ACCIONES: Record<string, { etiqueta: string; Icono: (props: ComponentProps<"svg">) => React.JSX.Element }> = {
  "/admin": { etiqueta: "Panel de admin", Icono: IconoDestellos },
  "/rankings": { etiqueta: "Rankings", Icono: IconoTrofeo },
  "/notificaciones": { etiqueta: "Notificaciones", Icono: IconoCampana },
  [HREF_MENU]: { etiqueta: "Menú de cuenta", Icono: IconoMenu },
};

/** Cuanto se queda marcada la accion tocada antes de volver a la capsula limpia. */
const PULSO_MS = 320;

const EstadoCabecera = createContext<{ avisos: number; abrirMenu: () => void }>({
  avisos: 0,
  abrirMenu: () => {},
});

/**
 * Dentro de una conversacion el chat ocupa toda la pantalla, sin esta
 * cabecera (pedido de Pedro, 22-nov-2026): solo su propia cabecera de vidrio,
 * los mensajes y la capsula de escribir. La lista de chats (/chat) la conserva.
 */
export const esConversacion = (ruta: string | null) => !!ruta && /^\/chat\/[^/]+/.test(ruta);

/**
 * El hilo de una publicacion ya lleva tres capas de vidrio (barra inferior,
 * boton de fotos y capsula de escribir): ahi la capsula de esta cabecera no
 * desenfoca, para no pasar el tope de tres por pantalla.
 */
export const esHiloDeComunidad = (ruta: string | null) =>
  !!ruta && /^\/comunidades\/[^/]+\/publicacion\/[^/]+/.test(ruta);

/**
 * Cabecera movil. Las acciones (Admin, Rankings, Notificaciones y el menu de
 * cuenta) van en UNA capsula de vidrio de 44 px (spec Liquid Glass de Javier,
 * 22-nov-2026): limpia en reposo, y al tocar o arrastrar entre los botones la
 * lente de glisse se desliza bajo el dedo, como en la barra inferior.
 *
 * Contrato con la app iOS (CromoNativo.swift), que oculta estas acciones y
 * dibuja su capsula nativa en su sitio: `header a[aria-label="Panel de
 * admin"|"Rankings"|"Notificaciones"]` y `header button[aria-label="Menú de
 * cuenta"]`, los cuatro con el mismo padre, el aviso de no leidas como
 * `[aria-label$="sin leer"]` DENTRO del enlace, y `data-cromo-cabecera` en la
 * capsula para que no quede su vidrio vacio debajo del nativo. Dentro de una
 * conversacion no hay cabecera: el puente no encuentra acciones y la app iOS
 * esconde tambien la suya.
 *
 * El fondo es opaco solo bajo el logo y la barra de estado; a la derecha el
 * contenido pasa por detras de la capsula y el vidrio lo refracta, como en la
 * barra inferior (globals.css, .cabecera-fondo).
 */
export function Header({ isAdmin, user, profile }: HeaderProps) {
  const pathname = usePathname();
  const { count: unreadNotifications } = useNotificationUnread();
  const [menuAbierto, setMenuAbierto] = useState(false);
  // La accion tocada se marca un momento y la capsula vuelve a estar limpia.
  // Sin esto, glisse dejaba la seleccion puesta en el enlace tocado.
  const [pulso, setPulso] = useState<string | null>(null);

  useEffect(() => {
    if (pulso === null) return;
    const reloj = window.setTimeout(() => setPulso(null), PULSO_MS);
    return () => window.clearTimeout(reloj);
  }, [pulso]);

  if (esConversacion(pathname)) return null;

  const hrefs = [
    ...(isAdmin ? ["/admin"] : []),
    "/rankings",
    "/notificaciones",
    ...(user ? [HREF_MENU] : []),
  ];
  // Sin texto visible: cada accion se nombra con su aria-label.
  const acciones: TabBarItem[] = hrefs.flatMap((href) => {
    const accion = ACCIONES[href];
    return accion ? [{ value: href, href, label: "", icon: <accion.Icono /> }] : [];
  });

  return (
    <header className="cabecera-fondo sticky top-0 z-40 pt-[env(safe-area-inset-top)]">
      <div className="flex items-center justify-between h-14 px-4 max-w-7xl mx-auto">
        {/* Logo */}
        <Link
          href="/"
          className="flex items-center gap-2 shrink-0 group"
          id="header-logo"
        >
          <div className="flex flex-col">
            <span className="font-heading font-bold text-xl leading-none tracking-tight text-fg">
              VICINO
            </span>
            <span className="mt-0.5 hidden text-[9px] font-semibold uppercase leading-none tracking-[0.15em] text-fg-dim sm:block">
              Confianza Local
            </span>
          </div>
        </Link>

        <EstadoCabecera.Provider value={{ avisos: unreadNotifications, abrirMenu: () => setMenuAbierto(true) }}>
          <TabBar
            items={acciones}
            value={pulso}
            onValueChange={setPulso}
            link={AccionCabecera}
            // Vidrio de verdad, como la barra inferior: el contenido pasa por
            // detras. En el hilo va plano (ver esHiloDeComunidad).
            className={cn("cabecera-vidrio", esHiloDeComunidad(pathname) && "vidrio-plano")}
            data-cromo-cabecera=""
            role={undefined}
          />
        </EstadoCabecera.Provider>

        {user && (
          <AccountMenuDrawer
            open={menuAbierto}
            onOpenChange={setMenuAbierto}
            userId={user.id}
            userName={publicProfileName(profile)}
            userAvatar={profile?.foto}
            username={profile?.username}
            userIsVendedor={profile?.es_vendedor ?? false}
          />
        )}
      </div>
    </header>
  );
}

/**
 * Cada accion de la capsula. glisse le pasa el href, la clase y su estado; el
 * menu de cuenta no navega, asi que es un <button> y no un enlace.
 */
function AccionCabecera({
  href,
  children,
  ...props
}: ComponentProps<"a"> & { href: string; "data-selected"?: string }) {
  const { avisos, abrirMenu } = useContext(EstadoCabecera);
  const accion = ACCIONES[href];
  if (!accion) return null;

  if (href === HREF_MENU) {
    const { className, draggable, "aria-current": ariaCurrent, "data-selected": seleccionada } = props;
    return (
      <button
        type="button"
        aria-label={accion.etiqueta}
        data-interaccion-control="menu"
        aria-haspopup="dialog"
        className={className}
        draggable={draggable}
        aria-current={ariaCurrent}
        data-selected={seleccionada}
        onClick={(event) => {
          // glisse abre con su propio click() al soltar y cancela el click
          // real que llega despues: ese no cuenta.
          if (event.defaultPrevented) return;
          abrirMenu();
        }}
      >
        {children}
      </button>
    );
  }

  return (
    <Link {...props} href={href} aria-label={accion.etiqueta}>
      {children}
      {href === "/notificaciones" && avisos > 0 && (
        <span
          className="pointer-events-none absolute right-2.5 top-1.5 h-[7px] w-[7px] rounded-full bg-danger"
          aria-label={`${avisos} notificaciones sin leer`}
        />
      )}
    </Link>
  );
}
