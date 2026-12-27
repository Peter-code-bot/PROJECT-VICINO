import { SkeletonLineas } from "@/components/shared/loading-skeletons";
import { EsqueletoDeConfiguracion } from "../esqueleto";

/**
 * Sin este archivo la ruta hereda el loading del padre, que describe la
 * configuracion entera y no cuatro interruptores. Y sin ningun loading, la
 * navegacion se queda sin dibujar hasta que el servidor contesta: es la leccion
 * de latencia del 5-sep-2026, cuando la app no tenia un solo loading.tsx.
 */
export default function Loading() {
  return (
    <EsqueletoDeConfiguracion subpantalla etiqueta="Cargando tus preferencias de notificaciones">
      <div className="space-y-2">
        <div className="ml-1 h-4 w-32 skeleton rounded-md" />
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex items-center gap-3 rounded-2xl bg-[color:var(--sidebar-bg)] px-4 py-3 shadow-[inset_0_0_0_1px_var(--border)]">
            <div className="h-9 w-9 shrink-0 skeleton rounded-full" />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="h-4 w-1/2 skeleton rounded-md" />
              <SkeletonLineas n={2} />
            </div>
            <div className="h-6 w-11 shrink-0 skeleton rounded-full" />
          </div>
        ))}
      </div>
    </EsqueletoDeConfiguracion>
  );
}
