"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Trash2, MoreVertical, MessageCircle } from "lucide-react";
import { UserAvatar } from "@/components/ui/user-avatar";
import { EtiquetaCuenta } from "@/components/chat/etiqueta-cuenta";
import { formatRelativeTime, cleanDisplayName } from "@vicino/shared";
import { toast } from "sonner";
import { CANALES_EXTERNOS, type CanalExterno } from "@/lib/chat/fila-externa";
import { etiquetaNoLeidos, paraCuenta } from "@/lib/chat/textos-de-cuenta";
import { hideChat } from "./actions";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";

/** Lo que devuelven hideChat y accionesDeOtraCuenta(...).ocultar. */
type ResultadoAlOcultar = { error?: string; success?: boolean };

interface ChatItemCardProps {
  onHidden?: () => void;
  /**
   * De donde viene la conversacion. Las de WhatsApp, Instagram y Messenger salen
   * en la misma lista que los chats de VICINO, con una etiqueta que lo dice,
   * abren su propio hilo y no tienen menu de eliminar aqui: se borran desde el
   * hilo, con la conversacion a la vista.
   */
  origen?: "vicino" | CanalExterno;
  chat: {
    id: string;
    // Nulable en la base (DEFAULT now()).
    updated_at: string | null;
    otherUser: { id: string; nombre: string; foto: string | null } | null;
    unread: number;
    productoTitulo: string | null;
    /** Solo en las de otra red: el ultimo mensaje, ya convertido en texto para la persona. */
    vistaPrevia?: string | null;
    /** Solo VICINO: el ultimo mensaje, en su propio renglon debajo de la publicacion. */
    ultimoMensaje?: string | null;
    /** Las que quien vende le puso a este cliente; solo las ve esa persona. */
    etiquetas?: string[];
  };
  /** En la bandeja unificada, la cuenta que recibio el chat: su mini avatar y «Para <cuenta> · ». */
  cuenta?: { nombre: string; foto: string | null };
  /** Como se oculta. Por defecto, la accion de servidor con la cookie de la cuenta activa. */
  ocultar?: (chatId: string) => Promise<ResultadoAlOcultar>;
  /** Corre antes de navegar: la fila de una cuenta dormida guarda ahi su pista de cuenta. */
  alAbrir?: () => void;
}

export function ChatItemCard({ chat, onHidden, origen = "vicino", cuenta, ocultar = hideChat, alAbrir }: ChatItemCardProps) {
  const { etiquetas = [] } = chat;
  const canal = origen === "vicino" ? null : CANALES_EXTERNOS[origen];
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const router = useRouter();

  async function handleDelete(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();

    if (!confirming) {
      setConfirming(true);
      return;
    }

    setDeleting(true);
    // El detalle va en una caja: un rechazo con undefined no puede pasar por exito.
    let fallo: { detalle: unknown } | null = null;
    try {
      const resultado = await ocultar(chat.id);
      if (resultado.error) fallo = { detalle: resultado.error };
    } catch (error) {
      // Rechaza sin red, con un 5xx o sin token de la cuenta dormida (R24).
      // Antes, un rechazo dejaba el menu en «Eliminando...» para siempre.
      fallo = { detalle: error };
    }
    if (fallo) {
      // El detalle crudo viene de PostgREST y no le sirve a nadie en pantalla:
      // se queda en consola. Lo que faltaba era decir que el toque no hizo nada;
      // hasta ahora el menú se quedaba igual y en silencio tras confirmar.
      console.error(fallo.detalle);
      toast.error("No se pudo eliminar el chat. Intenta de nuevo.");
      setDeleting(false);
      setConfirming(false);
    } else {
      setMenuOpen(false);
      // La lista vive en memoria: onHidden la recorta al instante y la propia
      // SessionCache vuelve a pedir /api/session/chats por su cuenta. Y la
      // accion ya llamo a revalidatePath("/chat"), asi que Next devuelve el
      // arbol fresco junto con su respuesta: el router.refresh() de antes era
      // un SEGUNDO render completo del layout del marketplace (seis consultas)
      // para llegar a la misma lista sin esta fila. Sin onHidden la tarjeta no
      // cuelga de esa lista y el refresh sigue siendo el unico camino para que
      // la pantalla refleje el borrado.
      if (onHidden) onHidden();
      else router.refresh();
    }
  }

  const handleMenuClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setMenuOpen(true);
  };

  return (
    <div className="relative overflow-hidden rounded-2xl group">
      <Link
        href={`${canal?.ruta ?? "/chat"}/${chat.id}`}
        className={`relative flex items-center gap-4 overflow-hidden rounded-2xl p-4 ${canal ? "pr-4" : "pr-12"} transition-all duration-300 ${
          chat.unread > 0
            ? "bg-[color:var(--sidebar-bg)] shadow-sm"
            : "bg-[color:var(--sidebar-bg)] hover:opacity-90"
        } ${menuOpen ? "scale-[0.98] opacity-90" : ""}`}
        draggable={false}
        onClick={alAbrir}
      >
        {chat.unread > 0 && (
          <div className="absolute left-0 top-0 bottom-0 w-1 bg-white" />
        )}

        <div className="relative shrink-0">
          <UserAvatar
            src={chat.otherUser?.foto}
            name={cleanDisplayName(chat.otherUser?.nombre)}
            size="lg"
            className="shadow-[0_0_0_2px_#121212]"
          />
          {/* Con cuenta, ese rincon es de su mini avatar y el contador pasa junto a la hora. */}
          {cuenta ? (
            <EtiquetaCuenta nombre={cuenta.nombre} foto={cuenta.foto} />
          ) : (
            chat.unread > 0 && (
              <span className="absolute -bottom-0.5 -right-0.5 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-white px-1 text-[10px] font-bold leading-none text-black shadow-[0_0_0_2px_#121212]">
                {chat.unread > 99 ? "99+" : chat.unread}
              </span>
            )
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="mb-1 flex items-center justify-between">
            <span className="flex min-w-0 items-center gap-2">
              <span
                className={`truncate text-base transition-colors ${
                  chat.unread > 0
                    ? "font-semibold text-[color:var(--fg)]"
                    : "font-medium text-[color:var(--fg)] group-hover:opacity-70"
                }`}
              >
                {cleanDisplayName(chat.otherUser?.nombre)}
              </span>
            </span>
            {cuenta ? (
              <span className="ml-2 flex shrink-0 items-center gap-2">
                <span suppressHydrationWarning className="whitespace-nowrap text-xs text-[color:var(--fg-dim)]">
                  {chat.updated_at ? formatRelativeTime(chat.updated_at) : null}
                </span>
                {chat.unread > 0 && (
                  <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-white px-1 text-[10px] font-bold leading-none text-black">
                    <span aria-hidden="true">{chat.unread > 99 ? "99+" : chat.unread}</span>
                    <span className="sr-only">{etiquetaNoLeidos(chat.unread)}</span>
                  </span>
                )}
              </span>
            ) : (
              <span suppressHydrationWarning className="ml-2 whitespace-nowrap text-xs text-[color:var(--fg-dim)]">
                {chat.updated_at ? formatRelativeTime(chat.updated_at) : null}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {/* Junto al nombre no cabia: en un telefono no se leia quien escribe. */}
            {canal ? (
              <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${canal.etiqueta}`}>
                <MessageCircle className="h-3 w-3" aria-hidden="true" />
                {canal.nombre}
              </span>
            ) : null}
            {cuenta || canal ? (
              <p
                className={`truncate text-sm ${
                  chat.unread > 0
                    ? "font-medium text-[color:var(--fg)]"
                    : "text-[color:var(--fg-muted)]"
                }`}
              >
                {cuenta ? paraCuenta(cuenta.nombre) : null}
                {/* Un titulo vacio cuenta como sin titulo, igual que en la rama sin cuenta. */}
                {canal ? (
                  chat.vistaPrevia ?? `Conversación de ${canal.nombre}`
                ) : chat.productoTitulo ? (
                  chat.productoTitulo
                ) : (
                  <span className="italic text-[color:var(--fg-dim)]">Chat general</span>
                )}
              </p>
            ) : chat.productoTitulo ? (
              <p
                className={`truncate text-sm ${
                  chat.unread > 0
                    ? "font-medium text-[color:var(--fg)]"
                    : "text-[color:var(--fg-muted)]"
                }`}
              >
                {chat.productoTitulo}
              </p>
            ) : (
              <p className="text-sm italic text-[color:var(--fg-dim)]">
                Chat general
              </p>
            )}
          </div>
          {/* Sin aria-label ni title: lo que escribio la otra persona no va en atributos, que los registros de clics si leen. */}
          {chat.ultimoMensaje ? (
            <p
              className={`truncate text-sm ${
                chat.unread > 0
                  ? "font-medium text-[color:var(--fg)]"
                  : "text-[color:var(--fg-muted)]"
              }`}
            >
              <span className="sr-only">Último mensaje: </span>
              {chat.ultimoMensaje}
            </p>
          ) : null}
          {/* Las etiquetas tampoco van en atributos: son notas privadas de quien vende. */}
          {etiquetas.length > 0 && (
            <p className="mt-1.5 flex min-w-0 gap-1.5">
              <span className="sr-only">Etiquetas: {etiquetas.join(", ")}</span>
              {etiquetas.slice(0, 2).map((etiqueta) => (
                <span key={etiqueta} aria-hidden="true" className="truncate rounded-full border border-[color:var(--border)] px-2 py-0.5 text-[11px] font-semibold text-[color:var(--fg-muted)]">
                  {etiqueta}
                </span>
              ))}
              {etiquetas.length > 2 && (
                <span aria-hidden="true" className="shrink-0 py-0.5 text-[11px] font-semibold text-[color:var(--fg-muted)]">+{etiquetas.length - 2}</span>
              )}
            </p>
          )}
        </div>
      </Link>

      {canal ? null : (
      <div className="absolute right-2 top-1/2 -translate-y-1/2 z-10">
        <DropdownMenu open={menuOpen} onOpenChange={(open) => {
          setMenuOpen(open);
          if (!open) setConfirming(false);
        }}>
          <DropdownMenuTrigger asChild>
            <button
              onClick={handleMenuClick}
              className="flex h-10 w-10 items-center justify-center rounded-full text-[color:var(--fg-muted)] transition-colors hover:bg-black/5 hover:text-[color:var(--fg)] dark:hover:bg-white/10"
              aria-label="Opciones del chat"
            >
              <MoreVertical className="h-5 w-5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48 p-2 rounded-xl">
            <DropdownMenuItem
              onClick={handleDelete}
              disabled={deleting}
              className={`flex items-center gap-2 px-3 py-3 rounded-lg font-medium transition-colors ${
                confirming
                  ? "bg-[color:var(--danger)] text-white focus:bg-[color:var(--danger)] focus:text-white"
                  : "text-[color:var(--danger)] focus:bg-red-50 focus:text-[color:var(--danger)] dark:focus:bg-red-950/30"
              } ${deleting ? "opacity-50" : "cursor-pointer"}`}
            >
              <Trash2 className="h-4 w-4" />
              <span>{deleting ? "Eliminando..." : confirming ? "¿Estás seguro?" : "Eliminar chat"}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      )}
    </div>
  );
}
