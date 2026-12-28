"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";

import { ConfirmarDialog } from "@/components/comunidades/confirmar-dialog";
import { Button } from "@/components/ui/button";
import { useFormularioQueConserva } from "@/hooks/use-formulario-que-conserva";
import { sinLanzar } from "@/lib/sin-lanzar";
import { cambiarEstadoCanalWhatsApp, conectarCanalWhatsApp, eliminarCanalWhatsApp } from "./actions";
import type { EstadoConexion } from "./apoyo";

export const INICIAL: EstadoConexion = { ok: false, mensaje: null };

export const CAMPO = "w-full rounded-md border border-[color:var(--border)] bg-[color:var(--bg)] px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-emerald-500";

/** Si la llamada se corta, contesta con la misma forma que las acciones de esta pagina. */
export async function sinCorte(accion: Promise<EstadoConexion>): Promise<EstadoConexion> {
  const resultado = await sinLanzar(accion);
  return "error" in resultado ? { ok: false, mensaje: resultado.error } : resultado;
}

export function ConectarCanalForm() {
  const { estado, pendiente, formulario } = useFormularioQueConserva<EstadoConexion>(
    (previo, datos) => sinCorte(conectarCanalWhatsApp(previo, datos)),
    INICIAL,
  );

  return (
    <form {...formulario} className="space-y-3 rounded-lg border p-4">
      <h2 className="font-semibold text-sm">Conectar un número a un negocio</h2>
      <p className="text-xs text-[color:var(--fg-muted)]">
        Los dos identificadores están en Meta for Developers → tu app → WhatsApp → API Setup. El negocio se
        busca por su usuario de VICINO (sin distinguir mayúsculas).
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-xs">
          <span className="font-medium">Usuario del negocio en VICINO</span>
          <input name="username" type="text" required maxLength={64} placeholder="@panaderia_ana" className={CAMPO} autoComplete="off" />
        </label>
        <label className="space-y-1 text-xs">
          <span className="font-medium">Número mostrado (opcional)</span>
          <input name="numero_mostrado" type="text" maxLength={24} placeholder="+1 555 025 3483" className={CAMPO} autoComplete="off" />
        </label>
        <label className="space-y-1 text-xs">
          <span className="font-medium">Phone number ID</span>
          <input name="phone_number_id" type="text" required inputMode="numeric" pattern="[0-9]{5,32}" placeholder="Solo dígitos" className={CAMPO} autoComplete="off" />
        </label>
        <label className="space-y-1 text-xs">
          <span className="font-medium">WhatsApp Business Account ID</span>
          <input name="waba_id" type="text" required inputMode="numeric" pattern="[0-9]{5,32}" placeholder="Solo dígitos" className={CAMPO} autoComplete="off" />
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

interface AccionesCanalProps {
  canalId: string;
  activo: boolean;
  etiqueta: string;
  /** Lo que se borra al desconectar, ademas de sus conversaciones. */
  que?: string;
  /** Su tienda ya lo desconecto: no le llega nada que pausar, y solo queda quitarlo. */
  yaDesconectado?: boolean;
  cambiarEstado?: (canalId: string, activo: boolean) => Promise<EstadoConexion>;
  /** Null cuando no se desconecta desde aqui: la conecto su tienda, y solo se puede pausar. */
  eliminar?: ((canalId: string) => Promise<EstadoConexion>) | null;
}

/** Sin acciones propias son las de un numero de WhatsApp; /admin/redes pasa las suyas. */
export function AccionesCanal({
  canalId,
  activo,
  etiqueta,
  que = "el número",
  yaDesconectado = false,
  cambiarEstado = cambiarEstadoCanalWhatsApp,
  eliminar = eliminarCanalWhatsApp,
}: AccionesCanalProps) {
  const [pendiente, start] = useTransition();
  const [resultado, setResultado] = useState<EstadoConexion | null>(null);
  const [preguntando, setPreguntando] = useState<"pausar" | "quitar" | null>(null);
  const seBorran = `Se borran ${que}, sus conversaciones y sus mensajes`;
  const [quitar, loQuePasa] = yaDesconectado
    ? ["Quitar", `${seBorran}, que su tienda todavía ve. Hazlo solo si ella lo pidió. No se puede deshacer.`]
    : ["Desconectar", `${seBorran}. No se puede deshacer.`];

  const ejecutar = (fn: () => Promise<EstadoConexion>) =>
    start(async () => {
      setResultado(await sinCorte(fn()));
    });

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex gap-2">
        {yaDesconectado ? null : (
          <Button
            type="button"
            size="sm"
            variant={activo ? "secondary" : "primary"}
            className="min-h-11"
            loading={pendiente}
            onClick={() => (activo ? setPreguntando("pausar") : ejecutar(() => cambiarEstado(canalId, true)))}
          >
            {activo ? "Pausar" : "Reactivar"}
          </Button>
        )}
        {eliminar ? (
          <Button
            type="button"
            size="sm"
            variant="danger"
            className="min-h-11"
            // Hay uno por cuenta, y este borra: quien no ve la fila tiene que oír de cuál es.
            aria-label={`${quitar} ${etiqueta}`}
            loading={pendiente}
            onClick={() => setPreguntando("quitar")}
          >
            {quitar}
          </Button>
        ) : null}
      </div>
      {resultado?.mensaje ? (
        <p className={resultado.ok ? "text-xs text-emerald-700 dark:text-emerald-300" : "text-xs text-[color:var(--danger)]"} aria-live="polite">
          {resultado.mensaje}
        </p>
      ) : null}
      <ConfirmarDialog
        open={preguntando === "pausar"}
        onOpenChange={() => setPreguntando(null)}
        titulo={`¿Pausar ${etiqueta}?`}
        cuerpo="El negocio no podrá responder hasta que lo reactives. Lo que le llegue se sigue guardando."
        confirmar="Pausar"
        onConfirmar={() => {
          setPreguntando(null);
          ejecutar(() => cambiarEstado(canalId, false));
        }}
      />
      {eliminar ? (
        <ConfirmarDialog
          open={preguntando === "quitar"}
          onOpenChange={() => setPreguntando(null)}
          titulo={`¿${quitar} ${etiqueta}?`}
          cuerpo={loQuePasa}
          confirmar={quitar}
          peligroso
          onConfirmar={() => {
            setPreguntando(null);
            start(async () => {
              const r = await sinCorte(eliminar(canalId));
              // Al desconectar, esta fila desaparece con todo lo que diga.
              if (r.ok) toast.success(r.mensaje);
              else setResultado(r);
            });
          }}
        />
      ) : null}
    </div>
  );
}
