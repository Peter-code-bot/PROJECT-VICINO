import { SkeletonLineas } from "@/components/shared/loading-skeletons";
import { EsqueletoDeConfiguracion, GRUPO } from "./esqueleto";

const Titulo = ({ ancho }: { ancho: string }) => <div className={`ml-1 h-4 ${ancho} skeleton rounded-md`} />;

/** Un grupo con sus renglones, cada uno con el ancho de su texto. */
const Renglones = ({ anchos }: { anchos: readonly string[] }) => (
  <div className={GRUPO}>
    {anchos.map((ancho, i) => (
      <div key={i} className="flex h-11 items-center gap-3 px-4">
        <div className="h-4 w-4 shrink-0 skeleton rounded-md" />
        <div className={`h-3.5 ${ancho} skeleton rounded-md`} />
      </div>
    ))}
  </div>
);

export default function Loading() {
  return (
    <EsqueletoDeConfiguracion etiqueta="Cargando la configuración">
      <div className="space-y-2">
        <Titulo ancho="w-16" />
        <Renglones anchos={["w-28", "w-24", "w-40", "w-36", "w-28", "w-40"]} />
      </div>
      {/* Las cuentas guardadas en el teléfono: siempre está al menos la de quien entra. */}
      <div className="space-y-2">
        <Titulo ancho="w-64" />
        <div className="h-8 overflow-hidden px-1 sm:h-4"><SkeletonLineas n={2} /></div>
        <div className={`${GRUPO} flex items-center gap-3 px-4 py-3`}>
          <div className="h-10 w-10 shrink-0 skeleton rounded-full" />
          <div className="h-13 flex-1"><SkeletonLineas n={3} /></div>
        </div>
      </div>
      <div className="space-y-2">
        <Titulo ancho="w-14" />
        <Renglones anchos={["w-24", "w-32"]} />
      </div>
    </EsqueletoDeConfiguracion>
  );
}
