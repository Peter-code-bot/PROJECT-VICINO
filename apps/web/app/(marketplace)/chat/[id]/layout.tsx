import type { ReactNode } from 'react';

// En movil la conversacion ocupa toda la pantalla: dentro de ella no hay
// cabecera global (components/layout/header.tsx, esConversacion), y la de
// ChatWindow ya deja el hueco del area segura de arriba.
export default function ChatDetailLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col overflow-hidden h-dvh md:h-[calc(100dvh-3.5rem)]">
      {children}
    </div>
  );
}
