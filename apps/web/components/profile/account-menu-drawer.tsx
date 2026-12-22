"use client";

import { useCallback, useState, useEffect } from "react";
import { createPortal } from "react-dom";
import Link, { useLinkStatus } from "next/link";
import { Switch } from "glisse";
import {
  User, Store, BadgeCheck, ShoppingBag, Calendar, Heart, Star,
  Bell, Lock, Sun, Moon, HelpCircle, MessageCircle, FileText,
  Shield, Info, Settings, ChevronRight, ChevronDown, Users, X, Loader2, Pencil,
  Stamp,
} from "lucide-react";
import { useTheme } from "next-themes";
import { useBodyScrollLock } from "@/hooks/use-body-scroll-lock";
import { HojaCuentas } from "@/components/cuentas/hoja-cuentas";
import { inicialDeNombre } from "@/lib/perfil/inicial-de-nombre";

interface AccountMenuDrawerProps {
  /** Lo que abre el cajon. Sin el, lo abre quien controle `open` (el header). */
  trigger?: React.ReactNode;
  /** Abierto o cerrado desde fuera; sin esto, el cajon lleva su propio estado. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** La cuenta con sesion. Con el, la fila de perfil abre la hoja "Cuentas". */
  userId?: string;
  userName?: string;
  userAvatar?: string | null;
  username?: string | null;
  /** Phase 9: hide /seller links when the user has not opted in to seller mode. */
  userIsVendedor?: boolean;
}

export function AccountMenuDrawer({ trigger, open: openControlado, onOpenChange, userId, userName, userAvatar, username, userIsVendedor = false }: AccountMenuDrawerProps) {
  const [openPropio, setOpenPropio] = useState(false);
  const open = openControlado ?? openPropio;
  const setOpen = useCallback((siguiente: boolean) => {
    if (openControlado === undefined) setOpenPropio(siguiente);
    onOpenChange?.(siguiente);
  }, [openControlado, onOpenChange]);
  // La hoja "Cuentas" (cambio de cuenta, decision D1): la fila de perfil la
  // abre encima del cajon, como el selector de Instagram.
  const [hojaAbierta, setHojaAbierta] = useState(false);
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- next-themes hydration pattern; refactor pendiente como follow-up tecnico
  useEffect(() => setMounted(true), []);

  useBodyScrollLock(open);

  // A4 sub-fase 4.2: convencion data-modal-open + Escape listener.
  // El smart back button del APK dispara un KeyboardEvent("Escape")
  // sintetico cuando detecta data-modal-open="true". Cualquier futuro
  // custom drawer (que no use Radix Dialog underneath) debe adoptar este
  // mismo patron para ser back-button-aware.
  //
  // Con la hoja de cuentas abierta, Escape (y el boton Atras) es para ELLA:
  // su propio listener la cierra y el cajon se queda. Sin esta guarda, un
  // solo Atras cerraba las dos capas de golpe.
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !hojaAbierta) setOpen(false);
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, hojaAbierta, setOpen]);

  function cerrarTodo() {
    setHojaAbierta(false);
    setOpen(false);
  }

  return (
    <>
      {trigger && <div onClick={() => setOpen(true)}>{trigger}</div>}

      {/* Backdrop + Drawer — portaled to body to escape the PageSwipeWrapper's
          transform ancestor (Phase 6), which would otherwise constrain
          `position: fixed` to the wrapper instead of the viewport. */}
      {mounted && open && createPortal(
        <div className="fixed inset-0 z-50" data-modal-open="true">
          <div className="absolute inset-0 bg-black/60" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-0 bottom-0 w-[85vw] max-w-sm bg-background border-l border-border/15 flex flex-col animate-slide-in-right">
            {/* Header */}
            <div className="flex items-center justify-between px-5 pt-[calc(env(safe-area-inset-top)+1.25rem)] pb-4 border-b border-border/15">
              <h2 className="text-base font-semibold text-foreground">Mi cuenta</h2>
              <button type="button" onClick={() => setOpen(false)} aria-label="Cerrar menú" className="regresar vidrio w-11 h-11 rounded-full flex items-center justify-center">
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            {/* User summary. Con userId, la fila abre la hoja "Cuentas"
                (cambiar de cuenta o agregar otra); el "▾" junto al nombre es la
                convencion de Instagram para "aqui hay mas cuentas". Dentro de la
                hoja, tocar la cuenta activa lleva a /perfil; y "Mi perfil" sigue
                a un toque en la seccion de abajo. */}
            {userName && (userId ? (
              <Link
                href="/perfil"
                role="button"
                prefetch={false}
                onClick={(event) => {
                  event.preventDefault();
                  // Los iPhone ya instalados leen y pulsan el primer enlace
                  // /perfil desde CromoNativo.swift. Conservar ese contrato
                  // permite abrir el selector sin actualizar el binario.
                  // La hoja nativa se cierra al elegir: retirar tambien su
                  // drawer web oculto, para no dejar un bloqueo invisible.
                  if (event.currentTarget.closest("[data-cromo-menu]")) setOpen(false);
                  setHojaAbierta(true);
                }}
                onKeyDown={(event) => {
                  if (event.key !== " ") return;
                  event.preventDefault();
                  event.currentTarget.click();
                }}
                aria-haspopup="dialog"
                aria-expanded={hojaAbierta}
                aria-label={`Cuentas: ${userName}. Cambiar de cuenta`}
                className="flex w-full items-center gap-3 px-5 py-4 text-left hover:bg-muted transition-colors border-b border-border/15"
              >
                <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center overflow-hidden shrink-0">
                  {userAvatar ? (
                    <img src={userAvatar} alt="" className="w-full h-full object-cover" />
                  ) : (
                    <span className="text-lg font-semibold">{inicialDeNombre(userName, "")}</span>
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-foreground truncate">
                    {userName}
                    <ChevronDown className="ml-1 inline-block h-4 w-4 align-[-2px] text-muted-foreground" aria-hidden="true" />
                  </p>
                  {username && <p className="text-xs text-muted-foreground">@{username}</p>}
                </div>
                <Users className="w-4 h-4 text-muted-foreground shrink-0" aria-hidden="true" />
              </Link>
            ) : (
              <Link href="/perfil" onClick={() => setOpen(false)}
                className="flex items-center gap-3 px-5 py-4 hover:bg-muted transition-colors border-b border-border/15">
                <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center overflow-hidden shrink-0">
                  {userAvatar ? (
                    <img src={userAvatar} alt={userName || "Avatar de usuario"} className="w-full h-full object-cover" />
                  ) : (
                    <span className="text-lg font-semibold">{inicialDeNombre(userName, "")}</span>
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-foreground truncate">{userName}</p>
                  {username && <p className="text-xs text-muted-foreground">@{username}</p>}
                </div>
                <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />
              </Link>
            ))}

            {/* Scrollable content */}
            <div className="flex-1 overflow-y-auto pb-[calc(env(safe-area-inset-bottom)_+_5rem)]">
              <Section label="Cuenta">
                {/* El binario iOS distingue las filas por href. /perfil queda
                    reservado al resumen que abre Cuentas; esta variante lleva
                    al mismo perfil sin confundirse con el selector. */}
                {userId && <Item href="/perfil?origen=menu" icon={User} label="Mi perfil" onClose={() => setOpen(false)} />}
                {userIsVendedor ? (
                  <>
                    <Item href="/seller" icon={Store} label="Mi tienda" onClose={() => setOpen(false)} />
                    <Item href="/perfil?edit=products" icon={Pencil} label="Editar cuadrícula" onClose={() => setOpen(false)} />
                    <Item href="/seller/verificacion" icon={BadgeCheck} label="Verificación" onClose={() => setOpen(false)} />
                  </>
                ) : (
                  <Item href="/perfil/editar" icon={User} label="Editar perfil" onClose={() => setOpen(false)} />
                )}
              </Section>

              <Section label="Actividad">
                <Item href="/historial" icon={ShoppingBag} label="Compras y ventas" onClose={() => setOpen(false)} />
                <Item href="/citas" icon={Calendar} label="Mis citas" onClose={() => setOpen(false)} />
                <Item href="/favoritos" icon={Heart} label="Favoritos" onClose={() => setOpen(false)} />
                <Item href="/tarjetas" icon={Stamp} label="Tarjetas de lealtad" onClose={() => setOpen(false)} />
              </Section>

              <Section label="Configuración">
                <Item href="/configuracion" icon={Settings} label="Configuración" onClose={() => setOpen(false)} />
                {/* Theme toggle inline */}
                <div className="flex items-center gap-3 px-5 py-3 hover:bg-muted transition-colors">
                  {mounted && theme === "dark" ? <Moon className="w-5 h-5 text-foreground shrink-0" /> : <Sun className="w-5 h-5 text-foreground shrink-0" />}
                  <span className="flex-1 text-foreground text-sm">Modo oscuro</span>
                  {mounted && (
                    <Switch
                      checked={theme === "dark"}
                      onCheckedChange={(oscuro) => setTheme(oscuro ? "dark" : "light")}
                      aria-label="Modo oscuro"
                      // La app iOS (CromoNativo.swift) lee si este interruptor
                      // esta encendido buscando \bbg-primary\b en su clase.
                      // «cromo-bg-primary» cumple ese patron y no es una
                      // utilidad de Tailwind: no pinta nada.
                      className={theme === "dark" ? "cromo-bg-primary" : undefined}
                    />
                  )}
                </div>
              </Section>

              <Section label="Soporte">
                <Item href="/terminos" icon={FileText} label="Términos y condiciones" onClose={() => setOpen(false)} />
                <Item href="/privacidad" icon={Shield} label="Política de privacidad" onClose={() => setOpen(false)} />
                <Item href="/centro-de-ayuda" icon={HelpCircle} label="Centro de ayuda" onClose={() => setOpen(false)} />
                <Item href="/acerca-de" icon={Info} label="Acerca de VICINO" onClose={() => setOpen(false)} />
              </Section>
            </div>

          </div>
        </div>,
        document.body
      )}
      {/* El puente de iOS oculta el drawer con visibility:hidden. La hoja de
          cuentas necesita su propio portal: dentro de ese drawer heredaba la
          invisibilidad y desaparecia al cerrar el menu nativo. */}
      {mounted && userId && createPortal(
        <HojaCuentas
          open={hojaAbierta}
          onClose={() => setHojaAbierta(false)}
          userId={userId}
          onNavegar={cerrarTodo}
        />,
        document.body
      )}
    </>
  );
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="py-2">
      <h3 className="px-5 pb-2 text-xs font-semibold text-muted-foreground uppercase tracking-wider">{label}</h3>
      {children}
    </div>
  );
}

/**
 * El galon de la derecha se convierte en spinner mientras la navegacion esta
 * en vuelo. useLinkStatus (next/link, disponible desde Next 15.3) solo funciona
 * DENTRO de un <Link>, de ahi que sea un componente aparte y no una variable.
 *
 * Es el arreglo directo de la queja "cada boton tiene que ser instantaneo": lo
 * que no puede ser instantaneo es la respuesta del servidor, pero el ACUSE DE
 * RECIBO si. Sin esto, tocar una entrada del menu no producia ningun efecto
 * visible hasta que la pantalla nueva estaba lista, y eso se lee como que la
 * aplicacion se colgo, no como que esta trabajando.
 */
function GalonOSpinner() {
  const { pending } = useLinkStatus();
  return pending ? (
    <Loader2 className="w-4 h-4 shrink-0 animate-spin text-[color:var(--brand)]" aria-hidden="true" />
  ) : (
    <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" aria-hidden="true" />
  );
}

function Item({ href, icon: Icon, label, onClose }: { href: string; icon: React.ComponentType<{ className?: string }>; label: string; onClose: () => void }) {
  return (
    <Link href={href} onClick={onClose}
      className="flex items-center gap-3 px-5 py-3 hover:bg-muted transition-colors text-foreground text-sm">
      <Icon className="w-5 h-5 shrink-0" />
      <span className="flex-1">{label}</span>
      <GalonOSpinner />
    </Link>
  );
}
