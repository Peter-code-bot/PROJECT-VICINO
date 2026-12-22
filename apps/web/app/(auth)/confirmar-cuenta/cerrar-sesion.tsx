"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useLogout } from "@/hooks/use-logout";
import { conTope } from "@/lib/auth/con-tope";
import { olvidarDesvios } from "./acciones";

/** Con otra cuenta guardada en el teléfono, cerrar esta regresa a aquella. */
export function CerrarSesion({ userId }: { userId: string }) {
  const [cerrando, setCerrando] = useState(false);
  const logout = useLogout(userId);

  async function cerrar() {
    setCerrando(true);
    // Quien entró con contraseña llegó desviado desde /perfil, y el navegador lo recuerda:
    // sin olvidarlo, al regresar a la otra cuenta la app salta entre las dos pantallas.
    // Si no se pudo, la otra cuenta entra cargando la app de nuevo, que también lo olvida.
    const olvidados = await conTope(olvidarDesvios()).then(() => true, () => false);
    const { error } = await logout({ recargar: !olvidados });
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
