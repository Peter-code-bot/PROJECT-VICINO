import { EsqueletoDeConfiguracion, GRUPO } from "../esqueleto";

export default function Loading() {
  return (
    <EsqueletoDeConfiguracion subpantalla etiqueta="Cargando tus personas bloqueadas">
      <div className={GRUPO}>
        {[0, 1].map((i) => (
          <div key={i} className="flex items-center gap-3 px-4 py-3">
            <div className="h-10 w-10 shrink-0 skeleton rounded-full" />
            <div className="h-3.5 w-1/3 skeleton rounded-md" />
            <div className="ml-auto h-11 w-28 shrink-0 skeleton rounded-xl" />
          </div>
        ))}
      </div>
    </EsqueletoDeConfiguracion>
  );
}
