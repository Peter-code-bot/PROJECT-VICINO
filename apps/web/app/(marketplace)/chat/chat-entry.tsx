"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { iniciarConversacion } from "./actions";
import { ConfirmarEntrada } from "./confirmar-entrada";
import { chatEntryRequest, chatEntryDestination } from "@/lib/atribucion/chat-entry";
import { prepararAperturaCompra } from "@/lib/atribucion/compra-panel-captura";
import { tomarTexto, tomarToque } from "@/lib/chat/entrada-chat";
import { leaveChatDraft } from "@/lib/chat/view-state";

export function ChatEntry({ sellerId, userId, productId, intent, purchaseKey }: {
  sellerId: string; userId: string; productId?: string; intent?: string; purchaseKey?: string;
}) {
  const router = useRouter();
  const request = useRef<ReturnType<typeof iniciarConversacion> | null>(null);
  const aceptada = useRef<boolean | null>(null);
  const [preguntar, setPreguntar] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const entrada = chatEntryRequest(sellerId, productId, intent, purchaseKey);
    // El toque se gasta al leerlo y React puede montar dos veces: se lee una sola.
    aceptada.current ??= tomarToque(entrada);
    if (!aceptada.current) {
      setPreguntar(true);
      return;
    }
    let cancelled = false;
    let subscribed = false;
    function enter() {
      if (subscribed || document.visibilityState !== "visible") return;
      subscribed = true;
      request.current ??= iniciarConversacion(entrada);
      request.current.then((result) => {
        if (cancelled) return;
        if (result.error) {
          router.replace(result.error.includes("contigo mismo") ? "/chat?selfChatError=1" : `/chat?chatError=${encodeURIComponent(result.error)}`);
        } else if (result.chatId) {
          const texto = tomarTexto(entrada);
          if (texto) leaveChatDraft(userId, result.chatId, texto);
          const compraLista = !!result.messageId && !!entrada.clave && prepararAperturaCompra(result.chatId, entrada.clave);
          router.replace(chatEntryDestination(result.chatId, productId, intent, purchaseKey, compraLista));
        } else setFailed(true);
      }).catch(() => { if (!cancelled) setFailed(true); });
    }
    enter();
    document.addEventListener("visibilitychange", enter);
    return () => { cancelled = true; document.removeEventListener("visibilitychange", enter); };
  }, [sellerId, userId, productId, intent, purchaseKey, router, preguntar]);

  if (preguntar) {
    return <ConfirmarEntrada
      vendedorId={sellerId}
      productoId={productId}
      compra={chatEntryRequest(sellerId, productId, intent, purchaseKey).intencion === "compra"}
      onAceptar={() => { aceptada.current = true; setPreguntar(false); }}
    />;
  }
  return <div className="p-6 text-center" role="status">{failed
    ? <><p>No se pudo abrir la conversación. Revisa tu conexión.</p><Link href="/chat" className="text-brand-texto underline">Volver a conversaciones</Link></>
    : "Abriendo conversación…"}</div>;
}
