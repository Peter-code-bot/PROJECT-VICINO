import type { ReactNode } from "react";

// La conversacion de WhatsApp vive dentro de /chat, junto a los demas chats.
// Como /chat/[id], en movil no hay cabecera global (header.tsx,
// esConversacion): aqui se deja el hueco del area segura de arriba y el mismo
// ancho que la lista de mensajes.
export default function WhatsAppConversacionLayout({ children }: { children: ReactNode }) {
  return (
    <div className="max-w-2xl mx-auto px-4 pt-[calc(env(safe-area-inset-top)+0.75rem)] pb-24 md:pt-4 md:pb-8">
      {children}
    </div>
  );
}
