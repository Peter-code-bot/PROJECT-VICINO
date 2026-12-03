"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { iniciarConversacion } from "./actions";
import { chatEntryRequest, chatEntryDestination } from "@/lib/atribucion/chat-entry";

export function ChatEntry({ sellerId, productId, intent, purchaseKey }: {
  sellerId: string; productId?: string; intent?: string; purchaseKey?: string;
}) {
  const router = useRouter();
  const request = useRef<ReturnType<typeof iniciarConversacion> | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let subscribed = false;
    function enter() {
      if (subscribed || document.visibilityState !== "visible") return;
      subscribed = true;
      request.current ??= iniciarConversacion(chatEntryRequest(sellerId, productId, intent, purchaseKey));
      request.current.then((result) => {
        if (cancelled) return;
        if (result.error) {
          router.replace(result.error.includes("contigo mismo") ? "/chat?selfChatError=1" : `/chat?chatError=${encodeURIComponent(result.error)}`);
        } else if (result.chatId) {
          router.replace(chatEntryDestination(result.chatId, productId, intent, purchaseKey));
        } else setFailed(true);
      }).catch(() => { if (!cancelled) setFailed(true); });
    }
    enter();
    document.addEventListener("visibilitychange", enter);
    return () => { cancelled = true; document.removeEventListener("visibilitychange", enter); };
  }, [sellerId, productId, intent, purchaseKey, router]);
  return <div className="p-6 text-center" role="status">{failed
    ? <><p>No se pudo abrir la conversación. Revisa tu conexión.</p><Link href="/chat" className="text-primary underline">Volver a conversaciones</Link></>
    : "Abriendo conversación…"}</div>;
}
