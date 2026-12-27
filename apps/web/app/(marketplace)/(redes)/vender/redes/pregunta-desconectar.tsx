"use client";

import { useRef } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NOMBRE_DE_RED, confirmacionDeSoltar, type FormaDeSoltar, type RedConectable } from "@/lib/redes/estados-de-conexion";

const BOTON_ROJO: Record<FormaDeSoltar, { texto: string; enCurso: string }> = {
  desconectar: { texto: "Desconectar", enCurso: "Desconectando…" },
  quitar: { texto: "Quitar y borrar", enCurso: "Quitando…" },
};

/**
 * Con la letra del sistema al doble, el alto fijo de `Button` cortaría su texto. Y
 * `aria-disabled`, no `disabled` ni `loading`: mientras contesta, el foco se queda.
 */
const BOTON = "h-auto min-h-12 flex-wrap px-2 py-3 aria-disabled:cursor-not-allowed aria-disabled:opacity-60 sm:px-6";

/**
 * El botón rojo puede salir justo donde estaba el que lo abrió en la fila: sin esta
 * pausa, el segundo toque de un doble toque confirma sin que nadie lea la pregunta.
 */
const PAUSA_TRAS_ABRIR_MS = 500;

/**
 * La de «Desconectar» y la de «Quitar y borrar». Se porta como ConfirmacionCuenta: foco
 * inicial en Cancelar, Escape y retorno del foco. No es esa porque sus botones no crecen:
 * con la letra al doble, en un teléfono, cortarían «Quitar y borrar».
 */
export function PreguntaDesconectar({ como, red, cuenta, abierta, soltando, sePuedeConectar, seBorra, onCerrar, onConfirmar, restaurarFoco }: {
  como: FormaDeSoltar;
  red: RedConectable;
  /** Al quitarla se dice cuál es: no se puede deshacer. */
  cuenta: string | null;
  abierta: boolean;
  soltando: boolean;
  /** Si no, se dice antes de confirmar que por ahora no hay cómo volver. */
  sePuedeConectar: boolean;
  /** Si no, al desconectar no se dice que después se borra: con la base de antes no pasa. */
  seBorra?: boolean;
  onCerrar: () => void;
  onConfirmar: () => void;
  restaurarFoco: () => void;
}) {
  const cancelarRef = useRef<HTMLButtonElement>(null);
  const abiertaEnRef = useRef(0);
  const { titulo, descripcion } = confirmacionDeSoltar(como, red, sePuedeConectar, seBorra, cuenta);
  const { texto, enCurso } = BOTON_ROJO[como];
  const cerrar = () => { if (!soltando) onCerrar(); };
  return (
    <Dialog open={abierta} onOpenChange={(sigue) => { if (!sigue) cerrar(); }}>
      <DialogContent showClose={false}
        className="max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] max-w-sm overflow-y-auto p-4 [overflow-wrap:anywhere] sm:p-6"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          abiertaEnRef.current = performance.now();
          cancelarRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restaurarFoco();
        }}>
        <DialogHeader>
          <DialogTitle>{titulo}</DialogTitle>
          <DialogDescription>{descripcion}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button ref={cancelarRef} type="button" variant="secondary" size="lg" className={BOTON} aria-disabled={soltando} onClick={cerrar}>Cancelar</Button>
          <Button type="button" variant="danger" size="lg" className={BOTON} aria-disabled={soltando}
            onClick={() => { if (performance.now() - abiertaEnRef.current >= PAUSA_TRAS_ABRIR_MS) onConfirmar(); }}>
            {soltando && <Loader2 className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden />}
            {texto}
          </Button>
        </DialogFooter>
        {/* Con la pregunta abierta, un lector de pantalla no lee el estado de la fila. */}
        <p role="status" className="sr-only">{soltando && `${enCurso} ${NOMBRE_DE_RED[red]}`}</p>
      </DialogContent>
    </Dialog>
  );
}
