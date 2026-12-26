"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ChevronRight, Loader2 } from "lucide-react";
import { pasarComunidad } from "@/app/(marketplace)/comunidades/acciones-mando";
import { BotonDeConfirmar } from "@/components/ui/boton-de-confirmar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { UserAvatar } from "@/components/ui/user-avatar";
import { avisarError } from "@/lib/avisar-error";
import { MENSAJE_SE_PUEDE_REPETIR, yaNoEsMiembro } from "@/lib/comunidades/errores";
import { aQuienPasarla } from "@/lib/comunidades/miembros";
import type { MiembroComunidad } from "@/lib/comunidades/tipos";
import { hapticMedium } from "@/lib/haptics";
import { sinLanzar } from "@/lib/sin-lanzar";
import type { PadronCompartido } from "./use-padron";

interface PasarComunidadProps {
  communityId: string;
  miUserId: string;
  /** El padron compartido con Miembros y Moderadores (vive en el panel). */
  padron: PadronCompartido;
  /** Ya no hay nada que pasar: la pase, o la base todavia no sabe. El panel quita la seccion. */
  onQuitar: () => void;
}

/**
 * Administrar > Pasar la comunidad: se elige a un miembro y se pregunta antes.
 * Son dos pasos del mismo dialogo, para que «Elegir a otra persona» regrese a
 * la lista. La base vuelve a comprobarlo todo (pasar_mando_comunidad).
 */
export function PasarComunidad({ communityId, miUserId, padron, onQuitar }: PasarComunidadProps) {
  const router = useRouter();
  const [abierto, setAbierto] = useState(false);
  const [elegida, setElegida] = useState<MiembroComunidad | null>(null);
  const [pasando, setPasando] = useState(false);
  const { miembros, hayMas, cargandoMas, cargarMas, cambiarRol, quitar } = padron;
  const personas = aQuienPasarla(miembros);

  function cambiarAbierto(v: boolean) {
    if (pasando) return;
    setAbierto(v);
    if (!v) setElegida(null);
  }

  async function pasar() {
    if (!elegida || pasando) return;
    const { user_id, nombre } = elegida;
    setPasando(true);
    void hapticMedium();
    const r = await sinLanzar(pasarComunidad({ community_id: communityId, user_id }), MENSAJE_SE_PUEDE_REPETIR);
    setPasando(false);
    if ("error" in r && yaNoEsMiembro(r.error)) {
      setElegida(null);
      quitar(user_id);
      toast.info(`${nombre} ya no estaba en la comunidad.`);
      return;
    }
    if ("error" in r) {
      avisarError(r.error);
      return;
    }
    setAbierto(false);
    setElegida(null);
    onQuitar();
    if ("sinFuncion" in r) {
      toast.info("Por ahora no se puede pasar la comunidad.");
      return;
    }

    const rol = r.data.mi_rol;
    if (rol === null) {
      // Se paso la primera vez, aunque la respuesta no llegara: no se sabe a quien, y no se afirma.
      toast.info("Ya no administras esta comunidad.");
    } else {
      cambiarRol(user_id, "owner");
      cambiarRol(miUserId, rol);
      toast.success(
        `${nombre} ya administra la comunidad. Tú te quedas ${rol === "moderator" ? "moderando" : "como miembro"}.`,
      );
    }
    // Quien modera sigue teniendo este panel, con menos secciones; los demas ya no.
    if (rol !== "moderator") router.replace(`/comunidades/${communityId}`);
    router.refresh();
  }

  if (padron.error) {
    return <p className="py-6 text-center text-sm text-[color:var(--fg-muted)]">{padron.error}</p>;
  }

  return (
    <div className="rounded-2xl bg-[color:var(--card-2)] px-4 py-3 shadow-[inset_0_0_0_1px_var(--border)]">
      {personas.length === 0 && !hayMas ? (
        // Puede haber mas miembros: a los suspendidos y a los de un bloqueo no los trae el padron.
        <p className="text-xs text-[color:var(--fg-muted)]">
          Por ahora no hay a quién pasársela. Cuando entre alguien más, aquí podrás hacerlo.
        </p>
      ) : (
        <>
          <p className="text-xs text-[color:var(--fg-muted)]">
            Tú te quedas como moderador, si hay lugar, o como miembro.
          </p>
          <Dialog open={abierto} onOpenChange={cambiarAbierto}>
            <DialogTrigger asChild>
              <Button type="button" variant="secondary" className="mt-3 min-h-11 w-full sm:w-auto">
                Pasar la comunidad
              </Button>
            </DialogTrigger>
            {/* md y no sm: es lo que piden los dos botones de la pregunta para caber en un renglon. */}
            <DialogContent className="max-w-md" showClose={!pasando}>
              {elegida ? (
                <>
                  <DialogHeader className="min-w-0 pr-6">
                    <DialogTitle className="break-words font-heading text-lg font-bold">
                      ¿Pasar la comunidad a {elegida.nombre}?
                    </DialogTitle>
                    <DialogDescription className="break-words text-sm leading-relaxed text-[color:var(--fg-muted)]">
                      {elegida.nombre} podrá cambiarla, nombrar moderadores y eliminarla. Tú dejarás de administrarla, y
                      solo {elegida.nombre} podría regresártela.
                    </DialogDescription>
                  </DialogHeader>
                  <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                    <Button type="button" variant="secondary" className="min-h-11" onClick={() => setElegida(null)} disabled={pasando}>
                      Elegir a otra persona
                    </Button>
                    <BotonDeConfirmar variant="primary" className="min-h-11" onClick={() => void pasar()} loading={pasando}>
                      Pasar la comunidad
                    </BotonDeConfirmar>
                  </div>
                </>
              ) : (
                <>
                  <DialogHeader className="min-w-0 pr-6">
                    <DialogTitle className="font-heading text-lg font-bold">¿A quién se la pasas?</DialogTitle>
                    <DialogDescription className="text-sm leading-relaxed text-[color:var(--fg-muted)]">
                      Te preguntaremos otra vez antes de pasarla.
                    </DialogDescription>
                  </DialogHeader>
                  <div className="-mx-2 max-h-[45dvh] overflow-y-auto overscroll-contain">
                    <ul>
                      {personas.map((m) => (
                        <li key={m.user_id}>
                          <FilaPersona persona={m} onElegir={() => setElegida(m)} />
                        </li>
                      ))}
                    </ul>
                    {hayMas && (
                      <div className="flex justify-center py-2">
                        <Button type="button" variant="secondary" className="min-h-11" onClick={() => void cargarMas()} disabled={cargandoMas}>
                          {cargandoMas && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                          Cargar más
                        </Button>
                      </div>
                    )}
                  </div>
                </>
              )}
            </DialogContent>
          </Dialog>
        </>
      )}
    </div>
  );
}

interface FilaPersonaProps {
  persona: MiembroComunidad;
  onElegir: () => void;
}

function FilaPersona({ persona, onElegir }: FilaPersonaProps) {
  const rol = persona.role === "moderator" ? "Moderador" : "Miembro";
  return (
    <button
      type="button"
      onClick={onElegir}
      // La foto lleva el nombre de alt: sin esto el lector de pantalla lo diria dos veces.
      aria-label={`${persona.nombre}, ${rol}`}
      className="flex min-h-14 w-full items-center gap-3 rounded-xl px-2 py-2 text-left transition-colors hover:bg-[color:var(--card-2)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[color:var(--fg)]"
    >
      <UserAvatar src={persona.foto} name={persona.nombre} size="md" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-[color:var(--fg)]">{persona.nombre}</span>
        <span className="block text-xs text-[color:var(--fg-muted)]">{rol}</span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-[color:var(--fg-muted)]" aria-hidden="true" />
    </button>
  );
}
