import { UNIDADES_PRECIO } from "@vicino/shared";
import { ChevronDown } from "lucide-react";
import { textoDeUnidad } from "@/lib/precio/unidad-del-precio";

/** " por mes" -> "Por mes" */
const enLaLista = (unidad: string) => textoDeUnidad(unidad).replace(/^ p/, "P");

/**
 * La unidad con la que abre el formulario; vacía si no tiene. `undefined` es que al editar no se pudo saber: ahí se
 * dice, y no se pregunta ni se manda, y así no se quita.
 */
export function unidadAlAbrir(guardada: string | null | undefined, editando: boolean): string | undefined {
  return editando && guardada === undefined ? undefined : guardada ?? "";
}

/**
 * Por qué se cobra el precio, debajo de él. Se llama como función: así su campo es del formulario. Sin precio a la
 * vista no se pregunta y se manda vacía; la elegida sigue ahí si vuelve al precio.
 */
export function campoDeUnidad(unidad: string | undefined, conPrecio: boolean, alElegir: (unidad: string) => void) {
  if (unidad === undefined) {
    return conPrecio && (
      <p className="text-xs text-muted-foreground">Ahora no podemos cambiar por qué se cobra. Se queda como está; inténtalo más tarde.</p>
    );
  }
  return (
    <>
      {conPrecio && (
        <>
          <label htmlFor="unidad_precio" className="text-sm font-medium text-foreground/80">
            Se cobra <span className="text-muted-foreground font-normal">(opcional)</span>
          </label>
          <div className="relative">
            <select
              id="unidad_precio"
              value={unidad}
              onChange={(e) => alElegir(e.target.value)}
              className="w-full appearance-none rounded-xl product-card-btn py-3 pl-4 pr-10 text-sm outline-none transition-all focus:ring-2 focus:ring-primary/20"
            >
              <option value="">Sin especificar</option>
              {UNIDADES_PRECIO.map((una) => <option key={una} value={una}>{enLaLista(una)}</option>)}
            </select>
            <ChevronDown aria-hidden className="pointer-events-none absolute right-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          </div>
        </>
      )}
      <input type="hidden" name="unidad_precio" value={conPrecio ? unidad : ""} />
    </>
  );
}
