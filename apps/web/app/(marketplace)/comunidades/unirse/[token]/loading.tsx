import { PantallaEnCamino, SkeletonLineas } from "@/components/shared/loading-skeletons";

/**
 * La tarjeta de una invitación vigente (components/comunidades/invitacion/vista-invitacion.tsx): foto, nombre, sus
 * datos, una frase y el botón para entrar. En el teléfono los datos y la frase ocupan dos renglones.
 */
export default function Loading() {
  return (
    <PantallaEnCamino etiqueta="Abriendo la invitación">
      <div className="mx-auto w-full max-w-lg px-4 pb-28 pt-6">
        <div className="rounded-3xl bg-[color:var(--card)] p-5 shadow-[inset_0_0_0_1px_var(--border)]">
          <div className="h-5 w-1/2 skeleton rounded-md" />
          <div className="mt-3 flex items-center gap-3">
            <div className="h-20 w-20 shrink-0 skeleton rounded-xl" />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="h-7 w-3/4 skeleton rounded-md" />
              <div className="h-3 w-1/3 skeleton rounded-md" />
            </div>
          </div>
          <div className="mt-3 h-5 w-2/3 skeleton rounded-md" />
          <div className="mt-1.5 h-5 w-1/3 skeleton rounded-md sm:hidden" />
          <div className="mt-4 h-12 overflow-hidden pt-1 sm:h-6"><SkeletonLineas n={2} /></div>
          <div className="mt-6 h-12 w-full skeleton rounded-xl" />
        </div>
      </div>
    </PantallaEnCamino>
  );
}
