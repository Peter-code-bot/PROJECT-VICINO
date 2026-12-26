import { PantallaEnCamino, SkeletonLineas } from "@/components/shared/loading-skeletons";

export const GRUPO = "overflow-hidden rounded-2xl bg-[color:var(--sidebar-bg)]";

/** Lo que Configuración y sus subpantallas tienen igual: arriba el título y, en las subpantallas, el regreso y una explicación. */
export function EsqueletoDeConfiguracion({ etiqueta, subpantalla = false, children }: {
  etiqueta: string;
  subpantalla?: boolean;
  children: React.ReactNode;
}) {
  return (
    <PantallaEnCamino etiqueta={etiqueta}>
      <div className="mx-auto max-w-lg space-y-6 px-4 py-8">
        <div>
          {subpantalla && <div className="mb-3 h-5 w-28 skeleton rounded-md" />}
          <div className="h-3 w-20 skeleton rounded-md" />
          <div className="mt-2 h-6 w-44 skeleton rounded-md" />
          {subpantalla && <div className="mt-4"><SkeletonLineas n={2} /></div>}
        </div>
        {children}
      </div>
    </PantallaEnCamino>
  );
}
