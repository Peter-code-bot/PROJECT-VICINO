"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { TipoQueSeOculta } from "@/lib/admin/contenido-oculto";
import { sinLanzar } from "@/lib/sin-lanzar";
import { unsuspendUser } from "../actions";
import { RESTAURAR } from "../report-row-actions";

const ESTILO_DE_BOTON = "px-2 py-1 rounded-md text-xs text-green-600 hover:bg-green-500/10 disabled:opacity-50";

/** Restaura algo cuyo reporte ya se cerró. Una cuenta pide además la clave, como en su cola. */
export function RestaurarOculto({ tipo, id }: { tipo: TipoQueSeOculta; id: string }) {
  const [pending, startTransition] = useTransition();
  const [clave, setClave] = useState("");
  const router = useRouter();

  function restaurar(accion: () => Promise<{ error?: string }>, aviso: string) {
    if (pending) return;
    startTransition(async () => {
      const res = await sinLanzar(accion());
      if (res.error) {
        toast.error(res.error);
        return;
      }
      toast.success(aviso);
      router.refresh();
    });
  }

  if (tipo === "user") {
    return (
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          restaurar(() => unsuspendUser(id, clave), "Cuenta restaurada");
        }}
      >
        <input
          type="password"
          value={clave}
          onChange={(event) => setClave(event.target.value)}
          autoComplete="off"
          aria-label="Clave de seguridad del panel"
          placeholder="Clave de seguridad"
          className="min-w-0 rounded-xl bg-[color:var(--card-2)] px-3 py-1.5 text-sm text-foreground shadow-[inset_0_0_0_1px_var(--border)] outline-none focus:shadow-[inset_0_0_0_1px_var(--brand-hi)]"
        />
        <button type="submit" disabled={pending || clave.length === 0} className={ESTILO_DE_BOTON}>
          Restaurar cuenta
        </button>
      </form>
    );
  }

  const contenido = RESTAURAR[tipo];
  return (
    <button
      type="button"
      onClick={() => restaurar(() => contenido.restaurar(id), contenido.aviso)}
      disabled={pending}
      className={ESTILO_DE_BOTON}
    >
      {contenido.boton}
    </button>
  );
}
