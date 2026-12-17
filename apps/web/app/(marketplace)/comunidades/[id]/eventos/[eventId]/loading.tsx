/**
 * Esqueleto de la pagina de un evento: cabecera, foto, titulo, datos y el
 * boton de asistir. Sin este archivo se veria el de la lista de eventos.
 */
export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-live="polite" className="mx-auto w-full max-w-lg pb-28">
      <span className="sr-only">Cargando el evento</span>
      <div className="flex items-center gap-3 px-4 pt-3 pb-2">
        <div className="h-11 w-11 skeleton rounded-full" />
        <div className="space-y-1.5">
          <div className="h-2.5 w-16 skeleton rounded-md" />
          <div className="h-4 w-40 skeleton rounded-md" />
        </div>
      </div>
      <div className="mt-2 space-y-4 px-4">
        <div className="aspect-[2/1] w-full skeleton rounded-2xl" />
        <div className="h-6 w-3/4 skeleton rounded-md" />
        <div className="space-y-3">
          <div className="h-4 w-1/2 skeleton rounded-md" />
          <div className="h-4 w-2/3 skeleton rounded-md" />
          <div className="aspect-video w-full skeleton rounded-2xl" />
          <div className="h-4 w-1/3 skeleton rounded-md" />
        </div>
        <div className="h-12 w-full skeleton rounded-full" />
      </div>
    </div>
  );
}
