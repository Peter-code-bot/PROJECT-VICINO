"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ChatItemCard } from "./chat-item-card";
import { WhatsAppEnVivo } from "./whatsapp/whatsapp-en-vivo";
import { AvisoDeCuenta, BandejaUnificada, useVencidas } from "@/components/chat/bandeja-unificada";
import { bandejaUnificadaActiva } from "@/lib/chat/bandeja-unificada";
import { filaDeChat } from "@/lib/chat/fila-de-chat";
import { filaDeWhatsApp } from "@/lib/chat/fila-de-whatsapp";
import { filaDeRed } from "@/lib/chat/fila-externa";
import { sesionVencida } from "@/lib/chat/textos-de-cuenta";
import { cuentasParaVivo } from "@/lib/chat/vivo-de-cuenta";
import { useCuentas } from "@/lib/cuentas/use-cuentas";
import { SessionScroll, useSessionData, DataRetry, type SessionSeed } from "@/components/layout/session-data-provider";
import { SkeletonLista } from "@/components/shared/loading-skeletons";
import type { getChatList } from "@/lib/chat-list-data";
import { mezclarPorFecha } from "@/lib/chat/mezclar-whatsapp";
type Data = NonNullable<Awaited<ReturnType<typeof getChatList>>>["value"];
export interface ChatListProps {
  /** Lo que trajo el render del servidor; sin ella (loading.tsx) se pide a la memoria de sesion. */
  seed?: SessionSeed<Data>;
}
export function ChatList({ seed }: ChatListProps) {
  const params = useSearchParams();
  const { data, error, retry, userId, updatedAt, mutate } = useSessionData<Data>("/api/session/chats", seed);
  // La bandeja de todas las cuentas del telefono: solo con el interruptor
  // encendido y alguna cuenta dormida en la boveda. Si no, la lista de hoy.
  const unificable = bandejaUnificadaActiva();
  const cuentas = useCuentas();
  const { vencidas, avisar } = useVencidas(unificable, cuentas);
  if (!data) {
    // Sin datos utilizables ni error se pinta la FORMA de la lista, no una
    // frase: es el mismo esqueleto que master pintaba desde loading.tsx y lo
    // que evita el salto de maqueta cuando llegan las filas. Con error se
    // conserva la cabecera para que el reintento tenga contexto.
    if (!error) return <SkeletonLista etiqueta="Cargando tus chats" />;
    return <div className="max-w-2xl mx-auto px-4 py-6"><h1 className="font-heading text-2xl font-bold">Mensajes</h1><DataRetry error={error} retry={retry} /></div>;
  }
  const { visibleChats } = data;
  // Una copia en memoria vieja (de antes de este cambio) no trae la clave.
  const whatsapp = data.whatsapp ?? null;
  const redes = data.redes ?? null;
  const showSelfChatBanner = params.get("selfChatError") === "1";
  // Motivo real cuando la conversacion no se pudo abrir: vendedor o producto
  // ya no disponibles, cuenta suspendida, cuota diaria agotada. Viene ya
  // traducido desde la accion; se recorta porque el parametro es de la URL y
  // no hay razon para pintar mas de una frase.
  const chatError = params.get("chatError");
  const chatErrorBanner = chatError && chatError.length > 0 ? chatError.slice(0, 160) : null;
  const unificada = unificable && cuentasParaVivo(cuentas, userId, true).length > 0;
  const quitarDeActiva = (chatId: string) =>
    mutate(current => ({ ...current, visibleChats: current.visibleChats.filter(item => item.id !== chatId) }));
  const externas = [...(whatsapp?.conversaciones ?? []).map(filaDeWhatsApp), ...(redes?.conversaciones ?? []).map(filaDeRed)];
  // La lista de una sola cuenta: sus chats de VICINO y sus conversaciones de
  // otras redes en una lista, la mas reciente arriba.
  const filas = mezclarPorFecha(visibleChats, externas);
  const vacio = (
    <div className="rounded-3xl product-card-custom px-4 py-20 text-center">
      <div className="mx-auto mb-6 flex h-20 w-20 items-center justify-center rounded-3xl product-card-btn">
        <span className="translate-y-1 text-4xl">💬</span>
      </div>
      <h2 className="mb-2 font-heading text-xl font-bold text-[color:var(--fg)]">
        Sin conversaciones
      </h2>
      <p className="mx-auto max-w-xs text-sm text-[color:var(--fg-muted)]">
        Tus chats con vendedores y compradores aparecerán aquí cuando empieces a interactuar.
      </p>
      <Link
        href="/buscar"
        className="mt-6 inline-flex items-center justify-center rounded-xl bg-[color:var(--brand)] px-6 py-2.5 text-sm font-semibold text-white transition-all hover:bg-[color:var(--brand-dark)]"
      >
        Explorar productos
      </Link>
    </div>
  );
  return (
    <div data-navigation-kind="chat_list" data-navigation-ready={`chats:${userId}:${updatedAt}`} className="max-w-2xl mx-auto px-4 pt-2 pb-8 sm:pt-4">
      <SessionScroll route="/chat" />
      {whatsapp ? <WhatsAppEnVivo negocioId={userId} /> : null}
      {redes ? (
        <WhatsAppEnVivo negocioId={userId} tabla="conversaciones_meta" faltanNombres={redes.conversaciones.some((c) => !c.perfil_consultado_at)} />
      ) : null}
      <DataRetry error={error} retry={retry} />
      {showSelfChatBanner && (
        <div className="mb-4 rounded-xl border border-[color:var(--warning)]/30 bg-[color:var(--warning)]/10 px-4 py-3 text-sm text-[color:var(--warning)]">
          No puedes iniciar un chat contigo mismo. Estabas en modo vista visitante de tu propio producto.
        </div>
      )}
      {chatErrorBanner && (
        <div
          role="status"
          className="mb-4 rounded-xl border border-[color:var(--warning)]/30 bg-[color:var(--warning)]/10 px-4 py-3 text-sm text-[color:var(--warning)]"
        >
          {chatErrorBanner}
        </div>
      )}
      <div className="mb-5">
        <h1 className="font-heading text-2xl font-bold text-[color:var(--fg)]">
          Mensajes
        </h1>
      </div>

      {/* Sigue aunque la bandeja se desmonte: la vencida pudo ser la unica dormida. */}
      {vencidas.map((cuenta) => (
        <AvisoDeCuenta key={cuenta.userId} texto={sesionVencida(cuenta.nombre)} />
      ))}

      {whatsapp?.error ? (
        <p role="status" className="mb-4 text-sm text-[color:var(--fg-muted)]">
          No se pudieron cargar tus conversaciones de WhatsApp. Se reintentará solo.
        </p>
      ) : null}
      {redes?.error ? (
        <p role="status" className="mb-4 text-sm text-[color:var(--fg-muted)]">
          No se pudieron cargar tus conversaciones de Instagram y Messenger. Se reintentará solo.
        </p>
      ) : null}

      {unificada ? (
        <BandejaUnificada
          activa={userId}
          chatsDeActiva={visibleChats}
          externasDeActiva={externas}
          alOcultarDeActiva={quitarDeActiva}
          alVencida={avisar}
          vacio={vacio}
        />
      ) : filas.length > 0 ? (
        <div className="space-y-3 stagger">
          {filas.map((fila) => {
            if (fila.tipo === "externa") {
              const conversacion = fila.conversacion;
              return <ChatItemCard key={`${conversacion.origen}:${conversacion.id}`} origen={conversacion.origen} chat={conversacion} />;
            }
            const chat = fila.chat;
            return (
              <ChatItemCard
                key={chat.id}
                onHidden={() => quitarDeActiva(chat.id)}
                chat={filaDeChat(chat, userId)}
              />
            );
          })}
        </div>
      ) : (
        vacio
      )}
    </div>
  );
}
