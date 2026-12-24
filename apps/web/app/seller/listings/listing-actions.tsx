"use client";

import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { toggleProductStatus } from "@/app/(marketplace)/vender/actions";
import { DeleteListingDialog } from "@/components/product/delete-listing-dialog";
import { EnlaceYQr } from "@/components/product/enlace-y-qr";
import { useOptimisticMutation } from "@/hooks/use-optimistic-mutation";
import { avisarError } from "@/lib/avisar-error";
import { AVISO_AGOTADA } from "@/lib/publicaciones/agotada";
import { toast } from "sonner";
import { Pencil, Eye, EyeOff, Trash2 } from "lucide-react";

const CLASE_DE_TEXTO =
  "min-h-11 px-1 text-xs font-semibold text-[color:var(--fg)] underline underline-offset-4 disabled:opacity-50";

interface ListingActionsProps {
  id: string;
  estatus: string;
  /** Aunque esté disponible, por ahora solo la ve su dueño. */
  enRevision: boolean;
  tipo: string | null;
  /** La dirección de su ficha. */
  ruta: string;
}

type ToggleArgs = { id: string; newStatus: "disponible" | "pausado" | "agotado" };

export function ListingActions({ id, estatus: initialEstatus, enRevision, tipo, ruta }: ListingActionsProps) {
  const [estatus, setEstatus] = useState(initialEstatus);
  const [deleteOpen, setDeleteOpen] = useState(false);
  // null: todavía no se abre. Después se queda montada, para que cierre con su animación.
  const [enlaceAbierto, setEnlaceAbierto] = useState<boolean | null>(null);
  const deleteTriggerRef = useRef<HTMLButtonElement>(null);

  const { mutate: toggleStatus, isPending: toggling } = useOptimisticMutation(
    ({ id, newStatus }: ToggleArgs) => toggleProductStatus(id, newStatus),
    {
      onMutate: ({ newStatus }) => {
        const previous = estatus;
        setEstatus(newStatus);
        return () => setEstatus(previous);
      },
      onSuccess: (_, { newStatus }) => {
        if (newStatus === "agotado") toast.success(AVISO_AGOTADA, { duration: 8000 });
      },
      onError: (e) => avisarError(e instanceof Error ? e.message : "No se pudo completar"),
      // No reconciliation: the server confirms exactly the newStatus we
      // requested or returns { error }, which triggers the rollback above.
    },
  );

  async function handleToggle() {
    const newStatus = estatus === "disponible" ? "pausado" : "disponible";
    await toggleStatus({ id, newStatus });
  }

  const seVe = estatus === "disponible";
  const agotada = estatus === "agotado";
  const busy = toggling || deleteOpen;

  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <div className="flex items-center gap-2 shrink-0">
        {/* Editar (Lápiz) -> VERDE */}
        <Link
          href={`/vender/${id}/editar`}
          className="flex items-center justify-center w-10 h-10 sm:w-11 sm:h-10 rounded-xl text-white bg-[#4A7970] hover:opacity-90 active:scale-95 transition-all shadow-xs shrink-0"
          title="Editar"
          aria-label="Editar publicación"
        >
          <Pencil className="h-4 w-4 shrink-0" />
        </Link>

        {/* Ocultar (Ojito diagonal) -> NEGRO */}
        <button
          type="button"
          onClick={handleToggle}
          disabled={busy}
          className="flex items-center justify-center w-10 h-10 sm:w-11 sm:h-10 rounded-xl text-white bg-[#1E222E] hover:opacity-90 active:scale-95 transition-all shadow-xs disabled:opacity-50 shrink-0"
          title={!seVe ? "Publicación oculta (clic para mostrar)" : enRevision ? "Ocultar publicación" : "Publicación visible (clic para ocultar)"}
          aria-label={seVe ? "Ocultar publicación" : "Mostrar publicación"}
        >
          {seVe ? (
            <Eye className="h-4 w-4 shrink-0" />
          ) : (
            <EyeOff className="h-4 w-4 shrink-0" />
          )}
        </button>

        {/* Eliminar (Basurero) -> ROJO */}
        <button
          ref={deleteTriggerRef}
          type="button"
          onClick={() => setDeleteOpen(true)}
          disabled={busy}
          className="flex items-center justify-center w-10 h-10 sm:w-11 sm:h-10 rounded-xl text-white bg-[#D6544D] hover:opacity-90 active:scale-95 transition-all shadow-xs disabled:opacity-50 shrink-0"
          title="Eliminar"
          aria-label="Eliminar publicación"
        >
          <Trash2 className="h-4 w-4 shrink-0" />
        </button>
        <DeleteListingDialog productId={id} open={deleteOpen} onOpenChange={setDeleteOpen} triggerRef={deleteTriggerRef} />
      </div>
      <div className="flex items-center gap-3">
        {/* En el teléfono está en el menú de la ficha; la ficha de computadora no tiene ese menú. En revisión no sale en
            ninguno de los dos: a quien recibiera el enlace le diría que no existe. */}
        {!enRevision && (
          <button type="button" onClick={() => setEnlaceAbierto(true)} className={`hidden sm:block ${CLASE_DE_TEXTO}`}>
            Enlace y QR
          </button>
        )}
        {tipo === "producto" && (seVe || agotada) && (
          <button
            type="button"
            onClick={() => void toggleStatus({ id, newStatus: agotada ? "disponible" : "agotado" })}
            disabled={busy}
            className={CLASE_DE_TEXTO}
          >
            {agotada ? "Volver a vender" : "Marcar agotada"}
          </button>
        )}
      </div>
      {enlaceAbierto !== null && createPortal(
        <EnlaceYQr open={enlaceAbierto} onClose={() => setEnlaceAbierto(false)} estatus={estatus} ruta={ruta} />,
        document.body,
      )}
    </div>
  );
}
