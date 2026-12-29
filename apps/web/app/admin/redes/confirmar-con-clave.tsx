"use client";

import { useState, useTransition, type ReactNode, type SubmitEvent } from "react";
import { toast } from "sonner";

import { BotonDeConfirmar } from "@/components/ui/boton-de-confirmar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import type { EstadoConexion } from "../whatsapp/apoyo";
import { CAMPO, sinCorte } from "../whatsapp/conectar-form";

interface ConfirmarConClaveProps {
  boton: string;
  /** Lo que se oye en ese botón, cuando su texto no basta. */
  etiqueta?: string;
  titulo: string;
  cuerpo: string;
  confirmar: string;
  /** Borra algo: el botón que confirma sale en rojo, y espera un momento. */
  peligroso?: boolean;
  /** Lo que se pide además de la clave, si hace falta algo. */
  children?: ReactNode;
  alAbrir?: () => void;
  hacer: (clave: string) => Promise<EstadoConexion>;
}

/** Un botón que pregunta antes, y pide la clave de seguridad del panel. */
export function ConfirmarConClave({ boton, etiqueta, titulo, cuerpo, confirmar, peligroso = false, children, alAbrir, hacer }: ConfirmarConClaveProps): React.JSX.Element {
  const [preguntando, setPreguntando] = useState(false);
  const [clave, setClave] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pendiente, start] = useTransition();

  function cambiar(preguntar: boolean): void {
    if (pendiente) return;
    if (preguntar) alAbrir?.();
    setPreguntando(preguntar);
    setClave("");
    setError(null);
  }

  function enviar(): void {
    if (clave === "" || pendiente) return;
    start(async () => {
      const { ok, mensaje } = await sinCorte(hacer(clave));
      // El error se queda en el diálogo, con lo escrito: si la clave estaba mal, se corrige ahí.
      setError(ok ? null : mensaje);
      if (!ok) return;
      setPreguntando(false);
      setClave("");
      toast.success(mensaje);
    });
  }

  return (
    <Dialog open={preguntando} onOpenChange={cambiar}>
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant="secondary" className="min-h-11" aria-label={etiqueta}>{boton}</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] max-w-sm overflow-y-auto" showClose={!pendiente}>
        <DialogHeader className="min-w-0 pr-8">
          <DialogTitle className="font-heading text-lg font-bold">{titulo}</DialogTitle>
          <DialogDescription className="text-sm leading-relaxed text-[color:var(--fg-muted)]">{cuerpo}</DialogDescription>
        </DialogHeader>
        <form onSubmit={(evento: SubmitEvent<HTMLFormElement>) => { evento.preventDefault(); enviar(); }} className="space-y-3">
          {children}
          <label className="block space-y-2 text-xs">
            <span className="block font-medium">Clave de seguridad del panel</span>
            <input type="password" required value={clave} onChange={(evento) => setClave(evento.target.value)} autoComplete="off" className={`${CAMPO} min-h-11`} />
          </label>
          {error ? <p role="alert" className="text-sm text-[color:var(--danger)]">{error}</p> : null}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="secondary" className="min-h-11" disabled={pendiente} onClick={() => cambiar(false)}>Cancelar</Button>
            {peligroso
              ? <BotonDeConfirmar className="min-h-11" disabled={clave === ""} loading={pendiente} onClick={enviar}>{confirmar}</BotonDeConfirmar>
              : <Button type="submit" className="min-h-11" disabled={clave === ""} loading={pendiente}>{confirmar}</Button>}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
