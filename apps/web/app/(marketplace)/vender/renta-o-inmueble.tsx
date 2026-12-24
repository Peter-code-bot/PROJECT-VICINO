import { Building, CheckCircle2 } from "lucide-react";
import { cn } from "@/lib/utils";
import type { CategorySelection } from "./product-form";

/**
 * «Renta o inmueble», la tercera opción al publicar.
 *
 * No es otro tipo de publicación: es un servicio con Inmuebles de categoría principal, y eso es lo único que se
 * manda y se guarda. Por eso una publicación o un borrador de antes de que existiera también la abren marcada, y
 * con otra categoría principal vuelve a ser «Servicio local».
 */
const INMUEBLES = "inmuebles";

export const TEXTOS_DE_RENTA = {
  nombre: "Renta o inmueble",
  titulo: "Ej: Cuarto amueblado en el Centro",
  descripcion: "Cuenta qué rentas o vendes, desde cuándo está disponible y qué incluye: muebles, agua, luz, internet, estacionamiento, depósito...",
  citas: "Quien se interese podrá apartar una hora para verlo",
  negociable: "Quien se interese puede proponer otro precio",
  sinPrecio: "No se mostrará precio. Quien se interese te contactará.",
  ubicacion: "Elige en el mapa dónde está.",
  entrega: "¿Cómo se ponen de acuerdo?",
} as const;

export { Building as IconoDeRenta };

export function esRentaOInmueble(tipo: "producto" | "servicio", categorias: CategorySelection[]): boolean {
  return tipo === "servicio" && categorias.some(({ slug, is_primary }) => slug === INMUEBLES && is_primary);
}

export function sinInmuebles(categorias: CategorySelection[]): CategorySelection[] {
  return categorias.filter(({ slug }) => slug !== INMUEBLES);
}

/** Inmuebles entra de principal y lo demás se conserva, hasta tres. */
export function conInmuebles(categorias: CategorySelection[]): CategorySelection[] {
  const lasDemas = sinInmuebles(categorias).map(({ slug }) => ({ slug, is_primary: false }));
  return [{ slug: INMUEBLES, is_primary: true }, ...lasDemas].slice(0, 3);
}

/** La opción, con el mismo aspecto que las dos de al lado. Se llama como función: así sus campos son del formulario. */
export function opcionDeRenta(marcada: boolean, alElegir: () => void) {
  return (
    <label className="group relative col-span-2 cursor-pointer">
      <input type="radio" name="tipo" value="servicio" checked={marcada} onChange={alElegir} className="peer sr-only" />
      <div className={cn(
        "flex flex-col items-center justify-center rounded-2xl p-4 text-center transition-all duration-200 peer-focus-visible:ring-2 peer-focus-visible:ring-primary",
        marcada ? "bg-white text-black" : "product-card-custom text-[color:var(--fg-muted)] hover:opacity-90"
      )}>
        <Building className={cn("mb-2 h-6 w-6 transition-colors", marcada ? "text-black" : "text-[color:var(--fg-muted)]")} />
        <span className="text-sm font-semibold">{TEXTOS_DE_RENTA.nombre}</span>{" "}
        <span className="mt-0.5 text-xs">Cuarto, departamento, casa, local o terreno</span>
      </div>
      {marcada && (
        <div className="absolute right-3 top-3 text-black">
          <CheckCircle2 className="h-4 w-4" />
        </div>
      )}
    </label>
  );
}
