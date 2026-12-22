"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { sinLanzar } from "@/lib/sin-lanzar";
import { verificarComunidad } from "./actions";

interface VerificarBotonProps {
  communityId: string;
  verificada: boolean;
}

export function VerificarBoton({ communityId, verificada }: VerificarBotonProps) {
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const loading = busy || pending;

  function alternar() {
    if (loading) return;
    setBusy(true);
    startTransition(async () => {
      const res = await sinLanzar(verificarComunidad(communityId, !verificada));
      setBusy(false);
      if ("error" in res && res.error) {
        toast.error(res.error);
        return;
      }
      toast.success(verificada ? "Verificación quitada" : "Organizador verificado");
      router.refresh();
    });
  }

  return (
    <button
      type="button"
      onClick={alternar}
      disabled={loading}
      className={
        verificada
          ? "shrink-0 rounded-md border px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-50 dark:hover:bg-red-950/30"
          : "shrink-0 rounded-md bg-green-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-green-700 disabled:opacity-50"
      }
    >
      {verificada ? "Quitar verificación" : "Verificar organizador"}
    </button>
  );
}
