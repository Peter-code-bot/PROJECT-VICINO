"use client";

import { useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { MoreVertical, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { ConfirmacionCuenta } from "@/components/cuentas/confirmacion-cuenta";
import { useSessionMutate } from "@/components/layout/session-data-provider";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { conTope } from "@/lib/auth/con-tope";
import { avisarError } from "@/lib/avisar-error";
import type { EnLista, getChatList } from "@/lib/chat-list-data";
import { CHATS_POR_PAGINA, rutaDeChats } from "@/lib/chat/lista-core";
import type { RedConectable } from "@/lib/redes/estados-de-conexion";
import { invalidateSessionData } from "@/lib/session-events";
import { sinLanzar } from "@/lib/sin-lanzar";
import { guardarBorrador } from "@/lib/whatsapp/borrador";
import { borrarConversacionDeRed, borrarMensajeDeRed, type ResultadoBorrar } from "../borrar-actions";

interface EnSuConversacion {
  red: RedConectable;
  conversacionId: string;
}

/** Lo que se dice antes de borrar. Un envio que fallo no esta en la otra app, y de uno sin confirmar no se sabe. */
function loQuePasa(estado?: string): string {
  const aqui = "Se borra solo en VICINO y no se puede recuperar.";
  if (estado === "fallido") return aqui;
  if (estado === "pendiente") return `${aqui} Si llegó, en la app de la otra persona sigue.`;
  return `${aqui} En la app de la otra persona sigue.`;
}

type Lista = NonNullable<Awaited<ReturnType<typeof getChatList>>>["value"];

function sinLaConversacion(lista: Lista, id: string): Lista {
  const quitar = <T extends { id: string }>(red: EnLista<T>): EnLista<T> =>
    red && { ...red, conversaciones: red.conversaciones.filter((conversacion) => conversacion.id !== id) };
  return { ...lista, whatsapp: quitar(lista.whatsapp), redes: quitar(lista.redes) };
}

/** Pregunta, borra y dice como quedo. La pregunta solo se monta al preguntar: hay un boton por mensaje. */
function useBorrar({ titulo, descripcion, detalle, borrar, alBorrar, restaurarFoco }: {
  titulo: string;
  descripcion: string;
  detalle?: ReactNode;
  borrar: () => Promise<ResultadoBorrar>;
  alBorrar: () => void;
  restaurarFoco: () => void;
}) {
  const [paso, setPaso] = useState<"nada" | "pregunta" | "borrando" | "borrado">("nada");
  const confirmar = async () => {
    setPaso("borrando");
    const resultado = await sinLanzar(conTope(borrar()), "No sabemos si se borró. Revisa tu internet e inténtalo de nuevo.");
    if ("error" in resultado) {
      setPaso("nada");
      avisarError(resultado.error);
      return;
    }
    setPaso("borrado");
    // La lista de Mensajes vive en memoria: ahi sigue lo que se borro.
    invalidateSessionData("/api/session/chats");
    alBorrar();
  };
  const pregunta = paso === "nada" ? null : (
    <ConfirmacionCuenta open onClose={() => setPaso("nada")} titulo={titulo} descripcion={descripcion}
      confirmar="Borrar" botones="lg" pendiente={paso !== "pregunta"} onConfirmar={confirmar} restaurarFoco={restaurarFoco}>
      {detalle}
    </ConfirmacionCuenta>
  );
  return { preguntar: () => setPaso("pregunta"), pregunta, borrado: paso === "borrado" };
}

/** El menu de la conversacion, junto a su nombre. */
export function OpcionesDeConversacion({ red, conversacionId, hasta }: EnSuConversacion & {
  /** La hora de lo ultimo que se ve. */
  hasta: string;
}) {
  const router = useRouter();
  const cambiarLoGuardado = useSessionMutate();
  const botonRef = useRef<HTMLButtonElement>(null);
  /** Lo que llega con la pregunta puesta, que tapa el hilo, no se ha visto: no se borra. */
  const hastaRef = useRef(hasta);
  const { preguntar, pregunta } = useBorrar({
    titulo: "¿Borrar esta conversación?",
    descripcion: loQuePasa(),
    borrar: () => borrarConversacionDeRed({ red, conversacionId, hasta: hastaRef.current }),
    // La pregunta se queda puesta hasta salir de aqui: lo que hay detras ya no existe.
    alBorrar: () => {
      // Sin esto se seguiria viendo en la lista hasta que contestara el servidor.
      cambiarLoGuardado<Lista>(rutaDeChats(CHATS_POR_PAGINA), (lista) => sinLaConversacion(lista, conversacionId));
      // Lo que se le estaba escribiendo tampoco se queda.
      guardarBorrador(conversacionId, { texto: "", envio: null });
      toast.success("Conversación borrada.");
      router.replace("/chat");
    },
    restaurarFoco: () => botonRef.current?.focus(),
  });
  return (
    <>
      {/* Con `modal` el body llevaria `overflow: hidden`, y asi la cabecera deja de ir fija: con el hilo
          hasta abajo, el menu se abriria donde no se ve. */}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button ref={botonRef} type="button" aria-label="Opciones de la conversación"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[color:var(--fg-muted)] transition-colors hover:bg-black/5 hover:text-[color:var(--fg)] dark:hover:bg-white/10">
            <MoreVertical className="h-5 w-5" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem destructive className="min-h-11 cursor-pointer px-3"
            onSelect={() => {
              hastaRef.current = hasta;
              preguntar();
            }}>
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            Borrar conversación
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {pregunta}
    </>
  );
}

/**
 * El boton de cada mensaje: junto a la burbuja y siempre a la vista, como el de reportar del chat
 * de VICINO. Encima de ella, o dejando el dedo puesto, estorbaria para seleccionar el texto. Va mas
 * marcado que aquel (opacity-40), que en claro casi no se distingue del fondo. Los margenes de
 * scroll son para el teclado: al llegar con Tab lo taparian el nombre o la caja, que van fijos.
 */
export function BorrarMensaje({ red, conversacionId, mensajeId, texto, estado, descritoPor }: EnSuConversacion & {
  mensajeId: string;
  /** Se lee en la pregunta, que tapa el hilo: en el telefono es facil tocar el boton de al lado. */
  texto: string;
  /** Como quedo su envio; el de la otra persona llega como «recibido». */
  estado: string;
  /** El id de lo que dice el mensaje: sin eso, todos los botones se oyen igual. */
  descritoPor: string;
}) {
  const botonRef = useRef<HTMLButtonElement>(null);
  const filaRef = useRef<HTMLElement | null>(null);
  const { preguntar, pregunta, borrado } = useBorrar({
    titulo: "¿Borrar este mensaje?",
    descripcion: loQuePasa(estado),
    // El margen va por fuera: en el mismo parrafo dejaria asomar el renglon que sigue.
    detalle: (
      <div className="rounded-lg bg-card-2 px-3 py-2">
        <p className="line-clamp-3 text-sm [overflow-wrap:anywhere]">{texto}</p>
      </div>
    ),
    borrar: () => borrarMensajeDeRed({ red, conversacionId, mensajeId }),
    alBorrar: () => toast.success("Mensaje borrado."),
    // Ya borrado no queda boton: el foco pasa a su hueco, que lo dice.
    restaurarFoco: () => (botonRef.current ?? filaRef.current)?.focus(),
  });
  if (borrado) return null;
  return (
    <>
      <button ref={botonRef} type="button" aria-label="Borrar mensaje" aria-haspopup="dialog" aria-describedby={descritoPor}
        onClick={() => {
          filaRef.current = botonRef.current?.closest("li") ?? null;
          preguntar();
        }}
        className="flex h-11 w-11 shrink-0 scroll-mb-[calc(env(safe-area-inset-bottom)+12rem)] scroll-mt-[calc(env(safe-area-inset-top)+5rem)] items-center justify-center rounded-full text-muted-foreground opacity-70 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100">
        <MoreVertical size={14} aria-hidden="true" />
      </button>
      {pregunta}
    </>
  );
}
