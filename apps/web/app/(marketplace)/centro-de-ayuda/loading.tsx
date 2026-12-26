import { PantallaEnCamino, SkeletonLineas } from "@/components/shared/loading-skeletons";
import { TEMAS_DE_AYUDA } from "@/lib/ayuda/preguntas";

const TARJETA = "rounded-2xl bg-[color:var(--sidebar-bg)]";
/** Los del índice. Su texto no se ve: le da a cada ficha su ancho, y así ocupan los mismos renglones que al llegar. */
const TEMAS = ["Seguridad", ...TEMAS_DE_AYUDA.map(({ titulo }) => titulo), "Escríbenos"];

export default function Loading() {
  return (
    <PantallaEnCamino etiqueta="Cargando el centro de ayuda">
      <div className="mx-auto max-w-3xl space-y-8 px-4 py-8 md:py-12">
        <div>
          <div className="h-9 w-60 skeleton rounded-md" />
          <div className="mt-3 h-4 w-56 skeleton rounded-md" />
          <div className="mt-4 flex flex-wrap gap-2">
            {TEMAS.map((tema) => (
              <div key={tema} className="flex h-11 items-center border border-transparent px-4 text-sm font-medium skeleton rounded-full"><span className="invisible">{tema}</span></div>
            ))}
          </div>
        </div>
        <div className="space-y-3">
          <div className="h-6 w-64 skeleton rounded-md" />
          <div className={`${TARJETA} space-y-4 p-4`}>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex gap-3">
                <div className="h-5 w-5 shrink-0 skeleton rounded-md" />
                <div className="flex-1"><SkeletonLineas n={2} /></div>
              </div>
            ))}
          </div>
        </div>
        <div className="space-y-3">
          <div className="h-6 w-32 skeleton rounded-md" />
          <div className={`${TARJETA} divide-y divide-[color:var(--border)]`}>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex h-12 items-center px-4">
                <div className="h-3.5 w-2/3 skeleton rounded-md" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </PantallaEnCamino>
  );
}
