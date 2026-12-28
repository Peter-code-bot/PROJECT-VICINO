"use client";

import { useState } from "react";
import type { DocumentoLegal } from "@vicino/shared";
import { toast } from "sonner";
import { olvidarDesvios } from "@/app/(auth)/confirmar-cuenta/acciones";
import { ConfirmacionCuenta } from "@/app/(auth)/confirmar-cuenta/confirmacion-cuenta";
import type { confirmarDocumentosCuenta } from "@/app/actions/legal";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DOCUMENTOS_CAMBIARON } from "@/lib/legal/documentos";

/** Por su ruta: desde esta pantalla la acción del servidor no llegaría (ver la ruta). */
const guardar: typeof confirmarDocumentosCuenta = async (datos) => {
  const respuesta = await fetch("/api/session/legal", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(datos),
  });
  return respuesta.json();
};

/** Las mismas casillas de /confirmar-cuenta, encima de lo que la persona estaba haciendo. */
export function ConfirmarEnPantalla({ userId, titulo, vigentes, ponerAlDia, devolverFoco, alCerrar, alConfirmar }: {
  userId: string;
  titulo: string;
  vigentes: Record<DocumentoLegal, string>;
  /** Vuelve a leer cuáles son las de hoy. */
  ponerAlDia: () => Promise<void>;
  /** Al cerrarse, por lo que sea. */
  devolverFoco: () => void;
  alCerrar: () => void;
  alConfirmar: () => void;
}) {
  const versiones = `${vigentes.terminos} ${vigentes.aviso}`;
  const [alAbrir] = useState(versiones);

  const confirmar: typeof confirmarDocumentosCuenta = async (datos) => {
    const resultado = await guardar(datos);
    if (!("error" in resultado) || resultado.error !== DOCUMENTOS_CAMBIARON) return resultado;
    // Ese texto pide recargar, y aquí se borraría lo escrito: se traen los de hoy a esta ventana.
    await ponerAlDia();
    return { error: "No pudimos guardar tu confirmación. Intenta de nuevo." };
  };

  function confirmado() {
    toast.success("Listo. Ya puedes seguir donde ibas.");
    // El navegador pudo guardar enlaces ya desviados a /confirmar-cuenta: esto los borra.
    // Si no se puede, el siguiente toque solo pasa por ahí.
    void olvidarDesvios().catch(() => {});
    alConfirmar();
  }
  return (
    <Dialog open onOpenChange={(abierto) => { if (!abierto) alCerrar(); }}>
      {/* Va encima de cualquier otra ventana, y ni su Escape ni el botón atrás de Android le
          llegan: la cerrarían con lo escrito. */}
      <DialogContent
        className="z-[10000] max-h-[calc(100dvh-2rem)] overflow-y-auto"
        onEscapeKeyDown={(evento) => evento.stopPropagation()}
        onCloseAutoFocus={(evento) => { evento.preventDefault(); devolverFoco(); }}
      >
        <DialogHeader>
          <DialogTitle className="pr-10">{titulo}</DialogTitle>
          <DialogDescription>
            Confirma los dos documentos para seguir. Lo que tienes escrito en esta pantalla no se borra.
          </DialogDescription>
        </DialogHeader>
        {versiones !== alAbrir && (
          <p role="alert" className="text-sm font-semibold">Los documentos volvieron a cambiar. Revisa los de hoy.</p>
        )}
        {/* La llave deja las casillas sin marcar: lo marcado era de las versiones de antes. */}
        <ConfirmacionCuenta
          key={versiones}
          userId={userId}
          destino="/"
          terminosVersion={vigentes.terminos}
          avisoVersion={vigentes.aviso}
          enPantalla={{ confirmar, alConfirmar: confirmado }}
        />
      </DialogContent>
    </Dialog>
  );
}
