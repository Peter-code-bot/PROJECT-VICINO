"use client";

/**
 * La hoja «Cambia a <cuenta> para hacer esto» (D10 de
 * openspec/changes/chat-multicuentas/design.md).
 *
 * En el chat de una cuenta dormida (chat-de-otra-cuenta.tsx), lo que solo
 * puede hacer la cuenta activa —vender, elegir producto, reportar, abrir el
 * perfil del otro— no corre como la activa: abre esta hoja, que cambia a la
 * cuenta del chat y vuelve al mismo chat, ya con esa cuenta activa.
 *
 * Al confirmar:
 *   1. La cuenta se relee de la boveda; si ya no esta, «Esa cuenta ya no está
 *      en este teléfono.».
 *   2. cambiarACuenta, el mismo cambio que la hoja «Cuentas».
 *   3. Si sale bien, se borra la pista de la bandeja y se navega como en
 *      hoja-cuentas.tsx: router.refresh() y, 50 ms despues,
 *      router.replace("/chat/<id>"). La pagina normal abre el chat con la
 *      cuenta nueva.
 *   4. Si falla, su mensaje. Sin sesion ninguna (la activa murio y la otra no
 *      entro) se va a /login, como en la hoja «Cuentas».
 *
 * Mientras cambia, la hoja se puede cerrar (Escape, el fondo, Cancelar): un
 * cambio colgado no deja a nadie atrapado. Si se cierra o se desmonta con el
 * cambio en vuelo, el fallo llega por toast.
 */
import { useEffect, useRef, useState, type JSX } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { BottomSheet } from "@/components/product/bottom-sheet";
import { Button } from "@/components/ui/button";
import { rutaDelCodigo } from "@/lib/auth/segundo-factor-al-entrar";
import { borrarPista } from "@/lib/chat/pista-de-cuenta";
import { CUENTA_YA_NO_ESTA, cambiaParaHacerlo, cambiarA } from "@/lib/chat/textos-de-cuenta";
import { buscarCuenta } from "@/lib/cuentas/boveda";
import { cambiarACuenta } from "@/lib/cuentas/cambio";
import { puertoCambioReal, reportarCuentas } from "@/lib/cuentas/puertos";
import { pedirRegistroPush } from "@/lib/push/registro";

export interface HojaCambiarParaActuarProps {
  open: boolean;
  onClose(): void;
  /** La cuenta del chat, con su nombre tal como se muestra (nombreVisible). */
  cuenta: { userId: string; nombre: string };
  chatId: string;
}

/** Lo que dice cambiarACuenta cuando no sabe que paso; aqui, si lanza. */
const SIN_CONEXION = "Sin conexión. Inténtalo de nuevo.";

export function HojaCambiarParaActuar({ open, onClose, cuenta, chatId }: HojaCambiarParaActuarProps): JSX.Element {
  const router = useRouter();
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // false con la hoja cerrada o desmontada: ahi el aviso va por toast.
  const visibleRef = useRef(open);
  useEffect(() => {
    visibleRef.current = open;
    return () => {
      visibleRef.current = false;
    };
  }, [open]);
  // Cada apertura empieza limpia. Se ajusta durante el render (estado
  // derivado de una prop), igual que la hoja «Cuentas».
  const [abiertaAntes, setAbiertaAntes] = useState(open);
  if (open !== abiertaAntes) {
    setAbiertaAntes(open);
    if (open) setError(null);
  }

  function avisar(mensaje: string): void {
    if (visibleRef.current) setError(mensaje);
    else toast.error(mensaje);
  }

  async function cambiar(): Promise<void> {
    if (ocupado) return;
    setError(null);
    const destino = buscarCuenta(cuenta.userId);
    if (!destino) {
      avisar(CUENTA_YA_NO_ESTA);
      return;
    }
    setOcupado(true);
    try {
      const resultado = await cambiarACuenta(destino, puertoCambioReal());
      if (!resultado.ok) {
        if (resultado.motivo === "sin_sesion") {
          toast.error(resultado.mensaje);
          onClose();
          window.location.replace("/login");
          return;
        }
        avisar(resultado.mensaje);
        // El paso 4 pudo soltar el token de push de la cuenta actual antes de
        // que el 6 fallara: se vuelve a pedir (es idempotente).
        if (resultado.motivo !== "en_curso") pedirRegistroPush();
        return;
      }
      borrarPista(chatId);
      onClose();
      // Navegacion BLANDA, como hoja-cuentas.tsx: el router lee document.cookie
      // en JS, y una navegacion completa podria salir sin la cookie nueva en
      // iOS. Mismo compas de 50 ms.
      router.refresh();
      const chat = `/chat/${chatId}`;
      setTimeout(() => router.replace(resultado.faltaCodigo ? rutaDelCodigo(chat) : chat), 50);
    } catch (excepcion) {
      // cambiarACuenta devuelve sus fallos: esto seria un error de programa.
      reportarCuentas("hoja_cambiar_para_actuar", excepcion, "warning");
      avisar(SIN_CONEXION);
      pedirRegistroPush();
    } finally {
      setOcupado(false);
    }
  }

  return (
    <BottomSheet open={open} onClose={onClose} title={cambiaParaHacerlo(cuenta.nombre)} zIndex={60}>
      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <Button type="button" variant="secondary" size="lg" onClick={onClose}>
          Cancelar
        </Button>
        <Button type="button" size="lg" loading={ocupado} onClick={() => void cambiar()} className="min-w-0">
          <span className="truncate">{cambiarA(cuenta.nombre)}</span>
        </Button>
      </div>
      {error && (
        <p role="alert" className="mt-3 rounded-xl bg-[rgba(255,59,48,0.08)] p-3 text-sm text-[color:var(--danger)] shadow-[inset_0_0_0_1px_rgba(255,59,48,0.25)]">
          {error}
        </p>
      )}
    </BottomSheet>
  );
}
