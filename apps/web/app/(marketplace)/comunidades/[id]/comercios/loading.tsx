/**
 * Esqueleto del directorio de comercios: cabecera, interruptor y tres
 * tarjetas. Sin este archivo se veria el de la comunidad ([id]/loading.tsx),
 * que no se parece.
 */
export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-live="polite" className="mx-auto w-full max-w-lg pb-28">
      <span className="sr-only">Cargando los comercios</span>
      <div className="flex items-center gap-3 px-4 pt-3 pb-2">
        <div className="h-11 w-11 skeleton rounded-full" />
        <div className="space-y-1.5">
          <div className="h-2.5 w-20 skeleton rounded-md" />
          <div className="h-4 w-40 skeleton rounded-md" />
        </div>
      </div>
      <div className="mt-2 px-4">
        <div className="h-16 skeleton rounded-2xl" />
      </div>
      <div className="mt-5 space-y-3 px-4">
        <div className="h-4 w-24 skeleton rounded-md" />
        {[0, 1, 2].map((i) => (
          <div key={i} className="rounded-2xl bg-[color:var(--sidebar-bg)] p-3">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 shrink-0 skeleton rounded-full" />
              <div className="flex-1 space-y-2">
                <div className="h-3.5 w-1/2 skeleton rounded-md" />
                <div className="h-3 w-1/3 skeleton rounded-md" />
              </div>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-1.5">
              {[0, 1, 2].map((j) => (
                <div key={j} className="aspect-square skeleton rounded-lg" />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
