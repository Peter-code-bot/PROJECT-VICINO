"use client";

import { useEffect } from "react";
import { registrarAperturaCompra } from "@/lib/atribucion/compra-panel-captura";

export function CapturaCompra({ chatId, clave }: { chatId: string; clave: string }) {
  useEffect(() => {
    function registrarVisible() {
      if (document.visibilityState === "visible") void registrarAperturaCompra(chatId, clave);
    }
    registrarVisible();
    document.addEventListener("visibilitychange", registrarVisible);
    return () => document.removeEventListener("visibilitychange", registrarVisible);
  }, [chatId, clave]);
  return null;
}
