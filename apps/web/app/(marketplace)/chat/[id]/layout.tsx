import type { ReactNode } from 'react';

// En movil la conversacion ocupa toda la pantalla: dentro de ella no hay
// cabecera global (components/layout/header.tsx, esConversacion), y la de
// ChatWindow ya deja el hueco del area segura de arriba.
// Lo de «empty:» es HuecoDePantalla para esta caja, que desde fuera no se ve vacia. Con CSS: si este marco llevara
// codigo, su esqueleto esperaria a que se bajara.
export default function ChatDetailLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col overflow-hidden h-dvh md:h-[calc(100dvh-3.5rem)] empty:before:m-auto empty:before:animate-[esqueleto-espera_180ms_step-end] empty:before:text-sm empty:before:text-fg-muted empty:before:content-['Abriendo…']">
      {children}
    </div>
  );
}
