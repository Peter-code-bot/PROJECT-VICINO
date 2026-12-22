"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useLogout } from "@/hooks/use-logout";

/** Con otra cuenta guardada en el teléfono, cerrar esta regresa a aquella. */
export function CerrarSesion() {
  const [cerrando, setCerrando] = useState(false);
  const logout = useLogout();

  async function cerrar() {
    setCerrando(true);
    const { error } = await logout();
    if (error) {
      toast.error(error);
      setCerrando(false);
    }
  }

  return (
    <button type="button" onClick={cerrar} disabled={cerrando} className="min-h-12 text-sm text-fg-muted underline disabled:opacity-60">
      {cerrando ? "Cerrando sesión…" : "Cerrar sesión"}
    </button>
  );
}
