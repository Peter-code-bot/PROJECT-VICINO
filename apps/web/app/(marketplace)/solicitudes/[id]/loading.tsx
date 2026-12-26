import { PantallaEnCamino, SkeletonLineas } from "@/components/shared/loading-skeletons";

/** La foto no se dibuja: muchas solicitudes no la tienen, y el hueco se cerraría de golpe. */
export default function Loading() {
  return (
    <PantallaEnCamino etiqueta="Cargando la solicitud">
      <div className="min-h-screen w-full pb-32">
        <div className="flex items-center gap-3 border-b border-border/50 px-4 py-3">
          <div className="h-11 w-11 shrink-0 skeleton rounded-full" />
          <div className="h-5 w-24 skeleton rounded-md" />
        </div>
        <div className="mx-auto max-w-2xl px-4 pt-5">
          <div className="mb-4 flex items-center gap-3">
            <div className="h-10 w-10 shrink-0 skeleton rounded-full" />
            <div className="flex-1 space-y-2">
              <div className="h-3.5 w-1/3 skeleton rounded-md" />
              <div className="h-3 w-1/5 skeleton rounded-md" />
            </div>
          </div>
          <div className="mb-3 h-7 w-3/4 skeleton rounded-md" />
          <div className="mb-4 h-11 pt-1 sm:h-6"><div className="h-full overflow-hidden"><SkeletonLineas n={2} /></div></div>
          <div className="mb-4 ml-auto h-6 w-16 skeleton rounded-lg" />
          <div className="mb-6 h-6 w-1/2 skeleton rounded-md" />
          <div className="mb-6 border-t border-border" />
          <div className="mb-4 h-6 w-28 skeleton rounded-md" />
          <div className="h-24 w-full skeleton rounded-2xl" />
        </div>
      </div>
    </PantallaEnCamino>
  );
}
