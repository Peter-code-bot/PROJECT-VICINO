"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Trash2 } from "lucide-react";
import { hapticMedium } from "@/lib/haptics";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { archivarComunidad } from "@/app/(marketplace)/comunidades/actions";
import { loQueFalta, nombreConfirmado, nombreParaEscribir } from "@/lib/comunidades/confirmar-nombre";
import { avisarError } from "@/lib/avisar-error";
import { sinLanzar } from "@/lib/sin-lanzar";
import { MENSAJE_GENERICO } from "@/lib/comunidades/errores";

interface EliminarComunidadProps {
  communityId: string;
  nombre: string;
}

/** A donde va quien elimino: su lista de comunidades, donde ya no aparece. */
const DESTINO_TRAS_ELIMINAR = "/?feed=comunidades&tab=mias";

/**
 * "Eliminar comunidad", solo para quien administra (el panel lo monta solo
 * para el owner y archivar_comunidad lo vuelve a comprobar en la base).
 *
 * Para la persona es eliminar: la comunidad desaparece para todos al momento.
 * Por debajo se ARCHIVA (archivar_comunidad): no se borra nada, el muro, los
 * eventos y el padron se quedan, y un admin de VICINO puede recuperarla si fue
 * un error. Por eso no hay DELETE: un borrado en cascada de un muro entero por
 * un toque equivocado no tendria vuelta (nota de la migracion base). Los eventos
 * que faltan por terminar si se cancelan, con aviso a quien iba, y recuperarla
 * no los devuelve (20261222235000).
 *
 * Confirmacion escribiendo el nombre (sin distinguir mayusculas ni tildes, y
 * sin los emojis: ver lib/comunidades/confirmar-nombre.ts). El boton de
 * confirmar no se activa hasta que coincide, y debajo de la casilla se lee que
 * falta. Mientras la peticion va no se puede cerrar el dialogo.
 */
export function EliminarComunidad({ communityId, nombre }: EliminarComunidadProps) {
  const router = useRouter();
  const [abierto, setAbierto] = useState(false);
  const [escrito, setEscrito] = useState("");
  const [pendiente, setPendiente] = useState(false);

  const coincide = nombreConfirmado(escrito, nombre);
  const falta = loQueFalta(escrito, nombre);

  function cambiarAbierto(v: boolean) {
    if (pendiente) return;
    setAbierto(v);
    if (!v) setEscrito("");
  }

  async function eliminar() {
    if (!coincide || pendiente) return;
    setPendiente(true);
    void hapticMedium();
    const r = await sinLanzar(archivarComunidad(communityId), MENSAJE_GENERICO);
    if ("error" in r) {
      setPendiente(false);
      avisarError(r.error);
      return;
    }
    toast.success(`Eliminaste ${nombre}.`);
    // pendiente se queda en true: la pagina se va y el dialogo no debe
    // volver a dejar confirmar mientras navega.
    router.replace(DESTINO_TRAS_ELIMINAR);
    router.refresh();
  }

  return (
    <>
      <div className="rounded-2xl bg-[color:var(--card-2)] px-4 py-3 shadow-[inset_0_0_0_1px_var(--border)]">
        <p className="text-xs text-[color:var(--fg-muted)]">
          La comunidad desaparece para todos sus miembros: nadie podrá ver su muro ni sus eventos, ni unirse.
        </p>
        <Button
          type="button"
          variant="danger"
          className="mt-3 min-h-11 w-full sm:w-auto"
          onClick={() => setAbierto(true)}
        >
          <Trash2 className="h-4 w-4" />
          Eliminar comunidad
        </Button>
      </div>

      <Dialog open={abierto} onOpenChange={cambiarAbierto}>
        <DialogContent className="max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] max-w-sm overflow-y-auto" showClose={!pendiente}>
          <DialogHeader className="min-w-0">
            <DialogTitle className="break-words font-heading text-lg font-bold">Eliminar {nombre}</DialogTitle>
            <DialogDescription className="text-sm leading-relaxed text-[color:var(--fg-muted)]">
              La comunidad desaparecerá para todos al momento: nadie podrá ver su muro ni sus eventos, ni
              unirse con un enlace. Sus próximos eventos se cancelarán y avisaremos a quienes marcaron
              Asistiré. Si fue un error, escribe a admin@vicinomarket.com para recuperarla; los eventos
              cancelados no vuelven.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void eliminar();
            }}
            className="space-y-2"
          >
            <label htmlFor="confirmar-nombre-comunidad" className="block break-words text-sm text-[color:var(--fg)]">
              Para confirmar, escribe <span className="font-semibold">{nombreParaEscribir(nombre)}</span>
            </label>
            <input
              id="confirmar-nombre-comunidad"
              type="text"
              value={escrito}
              onChange={(e) => setEscrito(e.target.value)}
              disabled={pendiente}
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              aria-describedby="falta-del-nombre"
              className="w-full rounded-xl border border-input bg-background px-4 py-3 text-sm text-foreground outline-none placeholder:text-muted-foreground/50 focus:ring-2 focus:ring-primary/20"
            />
            <p id="falta-del-nombre" role="status" className="min-h-4 break-words text-xs text-[color:var(--fg-muted)]">
              {falta}
            </p>
            <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="secondary" className="min-h-11" onClick={() => cambiarAbierto(false)} disabled={pendiente}>
                Cancelar
              </Button>
              <Button type="submit" variant="danger" className="min-h-11" disabled={!coincide} loading={pendiente}>
                Eliminar
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
