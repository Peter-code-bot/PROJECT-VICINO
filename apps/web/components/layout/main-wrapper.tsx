"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { olvidarTarjetaFueraDe } from "@/lib/navigation/tarjeta-tocada";
import { cn } from "@/lib/utils";

export function MainWrapper({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  // Aquí porque este marco sigue montado al pasar de una pantalla a otra. El
  // segundo es para lo que vive fuera de él, como iniciar sesión.
  useEffect(() => olvidarTarjetaFueraDe(pathname), [pathname]);
  useEffect(() => () => olvidarTarjetaFueraDe(null), []);

  // Check if we are inside a chat detail page
  const isChatDetail = pathname?.startsWith("/chat/") && pathname !== "/chat/";

  return (
    <main className={cn("flex-1", !isChatDetail && "shell-relleno-inferior")}>
      {children}
    </main>
  );
}
