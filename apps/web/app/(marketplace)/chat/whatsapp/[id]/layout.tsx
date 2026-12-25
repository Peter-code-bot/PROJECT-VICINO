import type { ReactNode } from "react";

// La conversacion de WhatsApp vive dentro de /chat, junto a los demas chats.
// Como /chat/[id], en movil no hay cabecera global (header.tsx,
// esConversacion): el hueco del area segura de arriba lo deja la del hilo, que
// se queda fija. Aqui va el mismo ancho que la lista de mensajes.
export default function WhatsAppConversacionLayout({ children }: { children: ReactNode }) {
  return (
    <div className="max-w-2xl mx-auto px-4 pb-24 md:pb-8">
      {children}
    </div>
  );
}
