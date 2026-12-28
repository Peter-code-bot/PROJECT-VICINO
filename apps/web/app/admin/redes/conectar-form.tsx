"use client";

import { Button } from "@/components/ui/button";
import { useFormularioQueConserva } from "@/hooks/use-formulario-que-conserva";
import { CAMPO, INICIAL, sinCorte } from "../whatsapp/conectar-form";
import type { EstadoConexion } from "../whatsapp/apoyo";
import { conectarPagina } from "./actions";

export function ConectarPaginaForm() {
  const { estado, pendiente, formulario } = useFormularioQueConserva<EstadoConexion>(
    (previo, datos) => sinCorte(conectarPagina(previo, datos)),
    INICIAL,
  );

  return (
    <form {...formulario} className="space-y-3 rounded-lg border p-4">
      <h2 className="font-semibold text-sm">Conectar una página a un negocio</h2>
      <p className="text-xs text-[color:var(--fg-muted)]">
        El identificador está en la configuración del negocio de Meta → Cuentas → Páginas. La página tiene que
        estar asignada al usuario del sistema. Si tiene un Instagram profesional vinculado, se conecta también.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-xs">
          <span className="font-medium">Usuario del negocio en VICINO</span>
          <input name="username" type="text" required maxLength={64} placeholder="@panaderia_ana" className={CAMPO} autoComplete="off" />
        </label>
        <label className="space-y-1 text-xs">
          <span className="font-medium">Identificador de la página de Facebook</span>
          <input name="pagina_id" type="text" required inputMode="numeric" pattern="[0-9]{5,32}" placeholder="Solo dígitos" className={CAMPO} autoComplete="off" />
        </label>
      </div>
      <div className="flex items-center justify-between gap-3">
        <p className={estado.ok ? "text-xs text-emerald-700 dark:text-emerald-300" : "text-xs text-[color:var(--danger)]"} aria-live="polite">
          {estado.mensaje ?? ""}
        </p>
        <Button type="submit" size="sm" loading={pendiente}>
          Conectar
        </Button>
      </div>
    </form>
  );
}
