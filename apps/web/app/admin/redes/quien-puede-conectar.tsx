"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";

import { ConfirmarDialog } from "@/components/comunidades/confirmar-dialog";
import { Button } from "@/components/ui/button";
import { useFormularioQueConserva } from "@/hooks/use-formulario-que-conserva";
import type { EstadoConexion } from "../whatsapp/apoyo";
import { CAMPO, INICIAL, sinCorte } from "../whatsapp/conectar-form";
import type { AbiertoATodas } from "./abierto-a-todas";
import { AbrirATodas } from "./abrir-a-todas";
import { deshabilitarTienda, habilitarTienda } from "./actions";
import type { TiendaHabilitada } from "./tiendas-habilitadas";

/** `aTodas`: ahora mismo puede cualquiera, esté o no en la lista. */
export function QuitarTienda({ tienda, aTodas }: { tienda: TiendaHabilitada; aTodas: boolean }) {
  const [abierto, setAbierto] = useState(false);
  const [pendiente, start] = useTransition();

  const quitar = () =>
    start(async () => {
      const { ok, mensaje } = await sinCorte(deshabilitarTienda(tienda.id));
      setAbierto(false);
      // Al quitarla, su renglón desaparece con todo lo que diga.
      if (ok) toast.success(mensaje);
      else toast.error(mensaje);
    });

  return (
    <>
      <Button type="button" size="sm" variant="secondary" className="min-h-11" aria-label={`Quitar a ${tienda.nombre}`} onClick={() => setAbierto(true)}>
        Quitar
      </Button>
      <ConfirmarDialog
        open={abierto}
        onOpenChange={setAbierto}
        titulo={`¿Quitar a ${tienda.nombre}?`}
        cuerpo={aTodas
          ? "Mientras esté abierto a todas las tiendas podrá seguir conectando sus redes. Si lo cierras, ya no."
          : "Ya no podrá conectar ni volver a conectar sus redes. Las que ya tiene conectadas siguen igual, y las puede soltar cuando quiera."}
        confirmar="Quitar"
        peligroso
        pendiente={pendiente}
        onConfirmar={quitar}
      />
    </>
  );
}

function quienPuede(aTodas: AbiertoATodas | null): string {
  if (!aTodas) return "No se pudo saber si está abierto a todas las tiendas. Recarga la página.";
  return aTodas.abierto
    ? "Cualquier tienda puede conectar sus propias cuentas desde «Mis redes». Esta lista vuelve a contar si lo cierras."
    : "Solo estas tiendas pueden conectar sus propias cuentas desde «Mis redes».";
}

/** `tiendas` es null cuando no se pudo leer la lista: agregar funciona igual. `aTodas`, cuando no se supo. */
export function QuienPuedeConectar({ tiendas, aTodas }: { tiendas: TiendaHabilitada[] | null; aTodas: AbiertoATodas | null }) {
  const { estado, pendiente, formulario } = useFormularioQueConserva<EstadoConexion>(
    (previo, datos) => sinCorte(habilitarTienda(previo, datos)),
    INICIAL,
  );

  return (
    <section aria-labelledby="quien-puede-conectar" className="space-y-3 rounded-lg border p-4">
      <h2 id="quien-puede-conectar" className="font-semibold text-sm">Quién puede conectar sus redes</h2>
      <p className="text-xs text-[color:var(--fg-muted)]">{quienPuede(aTodas)}</p>
      {aTodas?.sePuedeCambiar ? <AbrirATodas abierto={aTodas.abierto} /> : null}
      <form {...formulario} className="flex flex-wrap items-end gap-3">
        <label className="min-w-0 flex-1 space-y-1 text-xs">
          <span className="font-medium">Usuario de la tienda en VICINO</span>
          <input name="username" type="text" required maxLength={64} placeholder="@panaderia_ana" className={`${CAMPO} min-h-11`} autoComplete="off" />
        </label>
        <Button type="submit" size="sm" className="min-h-11" loading={pendiente}>
          Agregar
        </Button>
      </form>
      <p className={estado.ok ? "text-xs text-emerald-700 dark:text-emerald-300" : "text-xs text-[color:var(--danger)]"} aria-live="polite">
        {estado.mensaje ?? ""}
      </p>
      {tiendas === null ? <p className="text-sm text-[color:var(--danger)]">No se pudo cargar la lista. Recarga la página.</p> : null}
      {tiendas?.length === 0 ? <p className="text-sm text-[color:var(--fg-muted)]">Todavía no hay ninguna.</p> : null}
      {tiendas && tiendas.length > 0 ? (
        <ul className="divide-y divide-[color:var(--border)]">
          {tiendas.map((tienda) => (
            <li key={tienda.id} className="flex items-center gap-3 py-2">
              <p className="min-w-0 flex-1 truncate text-sm">
                {tienda.nombre}
                <span className="text-xs text-[color:var(--fg-muted)]">
                  {tienda.usuario ? ` @${tienda.usuario}` : ""}
                  {tienda.vende ? "" : " · ya no vende"}
                </span>
              </p>
              <QuitarTienda tienda={tienda} aTodas={aTodas?.abierto === true} />
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
