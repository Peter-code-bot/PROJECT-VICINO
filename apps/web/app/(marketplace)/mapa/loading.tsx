import { PantallaEnCamino } from "@/components/shared/loading-skeletons";

/** Buscador, filtros, zona y mapa, con las medidas de map-explorer.tsx: el mapa sale en el mismo sitio donde estaba su hueco. */
export default function Loading() {
  return (
    <PantallaEnCamino etiqueta="Abriendo el mapa">
      <div className="mx-auto w-full max-w-7xl space-y-3 px-3 py-3 sm:px-5">
        <div className="h-12 w-full skeleton rounded-2xl" />
        <div className="h-12 w-full skeleton rounded-2xl" />
        <div className="flex h-11 items-center justify-between gap-2">
          <div className="h-11 w-40 skeleton rounded-2xl" />
          <div className="h-4 w-24 skeleton rounded-md" />
        </div>
        <div className="h-[calc(100dvh-260px-var(--bottom-nav-h))] min-h-[340px] w-full skeleton rounded-3xl menu-lateral:h-[calc(100dvh-260px)] md:min-h-[440px]" />
      </div>
    </PantallaEnCamino>
  );
}
