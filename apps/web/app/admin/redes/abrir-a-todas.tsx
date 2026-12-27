"use client";

import { useState, useTransition, type SubmitEvent } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { CAMPO, sinCorte } from "../whatsapp/conectar-form";
import { abrirATodas } from "./actions";

const ABRIR = {
  boton: "Abrir a todas las tiendas",
  titulo: "¿Abrir «Mis redes» a todas las tiendas?",
  cuerpo:
    "Cualquier cuenta con modo vendedor que no esté suspendida podrá conectar sus redes, esté o no en la lista. " +
    "Ábrelo solo cuando Meta haya aprobado los permisos de la app.",
  confirmar: "Abrir a todas",
};

const CERRAR = {
  boton: "Dejar solo las de la lista",
  titulo: "¿Dejar solo las de la lista?",
  cuerpo:
    "Las tiendas que no están en la lista ya no podrán conectar ni volver a conectar sus redes. " +
    "Las redes que ya conectaron siguen igual, y las pueden soltar cuando quieran.",
  confirmar: "Dejar solo la lista",
};

/** Abre «Mis redes» a todas las tiendas, o la regresa a las de la lista. Pregunta antes, y pide la clave del panel. */
export function AbrirATodas({ abierto }: { abierto: boolean }): React.JSX.Element {
  const [preguntando, setPreguntando] = useState(false);
  // Lo que se preguntó al abrir el diálogo, y es lo que se manda: el panel puede refrescarse con otra cosa mientras se escribe la clave.
  const [abrir, setAbrir] = useState(!abierto);
  const [clave, setClave] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pendiente, start] = useTransition();
  const pregunta = abrir ? ABRIR : CERRAR;

  function cambiar(preguntar: boolean): void {
    if (pendiente) return;
    if (preguntar) setAbrir(!abierto);
    setPreguntando(preguntar);
    setClave("");
    setError(null);
  }

  function confirmar(evento: SubmitEvent<HTMLFormElement>): void {
    evento.preventDefault();
    start(async () => {
      const { ok, mensaje } = await sinCorte(abrirATodas(abrir, clave));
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
        <Button type="button" size="sm" variant="secondary" className="min-h-11">{(abierto ? CERRAR : ABRIR).boton}</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-sm overflow-y-auto" showClose={!pendiente}>
        <DialogHeader className="min-w-0 pr-8">
          <DialogTitle className="font-heading text-lg font-bold">{pregunta.titulo}</DialogTitle>
          <DialogDescription className="text-sm leading-relaxed text-[color:var(--fg-muted)]">{pregunta.cuerpo}</DialogDescription>
        </DialogHeader>
        <form onSubmit={confirmar} className="space-y-3">
          <label className="block space-y-2 text-xs">
            <span className="block font-medium">Clave de seguridad del panel</span>
            <input type="password" required value={clave} onChange={(evento) => setClave(evento.target.value)} autoComplete="off" className={`${CAMPO} min-h-11`} />
          </label>
          {error ? <p role="alert" className="text-sm text-[color:var(--danger)]">{error}</p> : null}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="secondary" className="min-h-11" disabled={pendiente} onClick={() => cambiar(false)}>Cancelar</Button>
            <Button type="submit" className="min-h-11" disabled={clave === ""} loading={pendiente}>{pregunta.confirmar}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
