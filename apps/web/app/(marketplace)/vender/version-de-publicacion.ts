import { createHash } from "node:crypto";
import type { Database } from "@/types/database.types";

type Fila = Database["public"]["Tables"]["products_services"]["Row"];

/** Lo que cambia quien edita. La fecha no sirve para saberlo: también la mueven las vistas. */
const COLUMNAS = [
  "titulo", "descripcion", "precio", "modo_precio", "ubicacion", "tipo_entrega", "estado", "color", "precio_negociable", "allow_appointments",
  "appointment_start_time", "appointment_end_time", "appointment_duration_minutes", "galeria_imagenes",
] as const satisfies ReadonlyArray<keyof Fila>;

type Editable = Pick<Fila, (typeof COLUMNAS)[number]> & {
  product_categories: ReadonlyArray<{ is_primary: boolean | null; categories: { slug: string } | null }> | null;
};

/** Cómo está una publicación. Dos iguales dicen que nadie la editó en medio. */
export function versionDePublicacion(publicacion: Editable): string {
  const categorias = (publicacion.product_categories ?? []).map((c) => `${c.categories?.slug}:${c.is_primary === true}`).sort();
  return createHash("sha256").update(JSON.stringify([COLUMNAS.map((columna) => publicacion[columna]), categorias])).digest("hex");
}
