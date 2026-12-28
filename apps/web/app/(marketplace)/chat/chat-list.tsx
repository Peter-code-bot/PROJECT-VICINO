"use client";

import { useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ChatItemCard } from "./chat-item-card";
import { WhatsAppEnVivo } from "./whatsapp/whatsapp-en-vivo";
import { AvisoDeReconexion } from "@/components/chat/aviso-de-reconexion";
import { AvisoDeCuenta, BandejaUnificada, useVencidas } from "@/components/chat/bandeja-unificada";
import { VerMasChats } from "@/components/chat/ver-mas-chats";
import { bandejaUnificadaActiva } from "@/lib/chat/bandeja-unificada";
import { clienteDelChat, conSusEtiquetas, filaDeChat } from "@/lib/chat/fila-de-chat";
import { filaDeWhatsApp } from "@/lib/chat/fila-de-whatsapp";
import { filaDeRed } from "@/lib/chat/fila-externa";
import { sesionVencida } from "@/lib/chat/textos-de-cuenta";
import { cuentasParaVivo } from "@/lib/chat/vivo-de-cuenta";
import { useCuentas } from "@/lib/cuentas/use-cuentas";
import { SessionScroll, useSessionData, DataRetry, type SessionSeed } from "@/components/layout/session-data-provider";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { SkeletonLista } from "@/components/shared/loading-skeletons";
import { pideActualizar } from "@/lib/avisar-error";
import type { getChatList } from "@/lib/chat-list-data";
import { CHATS_POR_PAGINA, rutaDeChats, unirChats, type ChatDeLista } from "@/lib/chat/lista-core";
import { mezclarPorFecha, yaToca } from "@/lib/chat/mezclar-whatsapp";
import { conEsaEtiqueta, etiquetasSugeridas } from "@/lib/chat/ficha-de-cliente";
import { useFichasDeClientes } from "@/hooks/use-fichas-de-clientes";
import { useChatsDeClientes, useMasChats } from "@/hooks/use-mas-chats";
import { FICHAS_DE_CLIENTE_ACTIVAS } from "@/lib/chat/bandera-fichas";
type Data = NonNullable<Awaited<ReturnType<typeof getChatList>>>["value"];
export interface ChatListProps {
  /** Lo que trajo el render del servidor; sin ella (loading.tsx) se pide a la memoria de sesion. */
  seed?: SessionSeed<Data>;
}
export function ChatList({ seed }: ChatListProps) {
  const params = useSearchParams();
  const { data, error, retry, userId, updatedAt, mutate, extend } = useSessionData<Data>(rutaDeChats(CHATS_POR_PAGINA), seed);
  // Desde donde sigue la lista; null si ya esta entera.
  const siguiente = data?.siguiente ?? null;
  const mas = useMasChats({ data, userId, extend, retry });
  // La bandeja de todas las cuentas del telefono: solo con el interruptor
  // encendido y alguna cuenta dormida en la boveda. Si no, la lista de hoy.
  const unificable = bandejaUnificadaActiva();
  const cuentas = useCuentas();
  const { vencidas, avisar } = useVencidas(unificable, cuentas);
  // Las etiquetas que quien vende les pone a sus clientes, y por cual se esta filtrando.
  // Si vende puede no saberse todavia: sus ventas pueden estar entre los chats que faltan.
  const vende = FICHAS_DE_CLIENTE_ACTIVAS && (siguiente !== null || (data?.visibleChats.some((chat) => clienteDelChat(chat, userId) !== null) ?? false));
  const fichas = useFichasDeClientes(userId, vende);
  const [etiqueta, setEtiqueta] = useState<string | null>(null);
  const conLaEtiqueta = etiqueta === null || siguiente === null ? [] : conEsaEtiqueta([...fichas], etiqueta, ([, ficha]) => ficha.etiquetas);
  const buscados = useChatsDeClientes(userId, conLaEtiqueta.map(([cliente]) => cliente), data);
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
  const cortes = siguiente ? [siguiente.fecha] : [];
  const conSusRedes = (chats: readonly ChatDeLista[]) => mezclarPorFecha(chats, externas.filter((fila) => yaToca(fila, cortes)));
  const filas = conSusRedes(visibleChats);
  const etiquetasDe = (fila: (typeof filas)[number]) =>
    fila.tipo === "externa" ? [] : fichas.get(clienteDelChat(fila.chat, userId) ?? "")?.etiquetas ?? [];
  // Con la lista a medias salen de todas sus fichas: el chat puede estar entre los que faltan.
  const usadas = etiquetasSugeridas(siguiente ? [...fichas.values()].map((ficha) => ficha.etiquetas) : filas.map(etiquetasDe), []);
  // Si se quito la ultima con esa etiqueta, vuelven todas.
  const filtro = etiqueta !== null && usadas.includes(etiqueta) ? etiqueta : null;
  const filasVisibles = conEsaEtiqueta(filtro === null ? filas : conSusRedes(unirChats(buscados.chats, visibleChats)), filtro, etiquetasDe);
  // Lo que falta por traer: la pagina que sigue o, con un filtro, los chats de esa etiqueta.
  const porTraer = filtro === null ? siguiente && mas : (buscados.cargando || buscados.error) && buscados;
  // Ahi pedirlos otra vez no sirve: hay que volver a cargar la pagina.
  const hayQueActualizar = porTraer && porTraer.error && pideActualizar(porTraer.error) ? porTraer.error : null;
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
      <AvisoDeReconexion caidas={[...(redes?.porReconectar ?? []), ...(whatsapp?.porReconectar ?? [])]} />
      {showSelfChatBanner && (
        <div className="mb-4 rounded-xl border border-[color:var(--warning)]/30 bg-[color:var(--warning)]/10 px-4 py-3 text-sm text-[color:var(--fg)]">
          No puedes iniciar un chat contigo mismo. Estabas en modo vista visitante de tu propio producto.
        </div>
      )}
      {chatErrorBanner && (
        <div
          role="status"
          className="mb-4 rounded-xl border border-[color:var(--warning)]/30 bg-[color:var(--warning)]/10 px-4 py-3 text-sm text-[color:var(--fg)]"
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
          chatsDeActiva={conSusEtiquetas(visibleChats, userId, fichas)}
          masDeActiva={siguiente && { siguiente, ...mas }}
          externasDeActiva={externas}
          alOcultarDeActiva={quitarDeActiva}
          alVencida={avisar}
          vacio={vacio}
        />
      ) : filas.length > 0 ? (
        <>
        {usadas.length > 0 && (
          <div role="group" aria-label="Filtrar por etiqueta" className="-mx-4 mb-4 flex gap-2 overflow-x-auto px-4">
            {[null, ...usadas].map((opcion) => (
              <button
                key={opcion ?? ""}
                type="button"
                aria-pressed={filtro === opcion}
                onClick={() => setEtiqueta(opcion)}
                className="inline-flex min-h-9 shrink-0 items-center rounded-full border border-[color:var(--border)] px-3 text-xs font-semibold text-[color:var(--fg-muted)] aria-pressed:bg-[color:var(--fg)] aria-pressed:text-[color:var(--bg)]"
              >
                {opcion ?? "Todos"}
              </button>
            ))}
          </div>
        )}
        <div className="space-y-3 stagger">
          {filasVisibles.map((fila) => {
            if (fila.tipo === "externa") {
              const conversacion = fila.conversacion;
              return <ChatItemCard key={`${conversacion.origen}:${conversacion.id}`} origen={conversacion.origen} chat={conversacion} />;
            }
            const chat = fila.chat;
            return (
              <ChatItemCard
                key={chat.id}
                onHidden={() => { quitarDeActiva(chat.id); buscados.quitar(chat.id); }}
                chat={{ ...filaDeChat(chat, userId), etiquetas: etiquetasDe(fila) }}
              />
            );
          })}
        </div>
        {filasVisibles.length === 0 && !porTraer && (
          <p role="status" className="py-8 text-center text-sm text-[color:var(--fg-muted)]">No tienes chats con esta etiqueta.</p>
        )}
        {hayQueActualizar ? (
          <div role="alert" className="mt-4 text-center text-sm text-[color:var(--fg-muted)]">
            <p className="mb-3">{hayQueActualizar}</p>
            <BotonActualizar mensaje={hayQueActualizar} />
          </div>
        ) : porTraer && <VerMasChats cargando={porTraer.cargando} error={porTraer.error} verMas={porTraer.verMas} />}
        </>
      ) : (
        vacio
      )}
    </div>
  );
}
