import { formatPrice, type UnidadPrecio } from "@vicino/shared";

type Forma = "entera" | "corta";

// Con su espacio o su diagonal: se pegan tal cual al precio.
const COMO_SE_LEE: Record<UnidadPrecio, Record<Forma, string>> = {
  hora: { entera: " por hora", corta: "/hora" },
  dia: { entera: " por día", corta: "/día" },
  noche: { entera: " por noche", corta: "/noche" },
  mes: { entera: " por mes", corta: "/mes" },
  pieza: { entera: " por pieza", corta: "/pieza" },
  kilo: { entera: " por kilo", corta: "/kilo" },
};
const TEXTOS = new Map<string, Record<Forma, string>>(Object.entries(COMO_SE_LEE));

/** Lo que va pegado al precio: « por mes» o, en una tarjeta, «/mes». Vacío sin unidad, o con una que esta web no conoce. */
export function textoDeUnidad(unidad: string | null | undefined, forma: Forma = "entera"): string {
  return TEXTOS.get(unidad ?? "")?.[forma] ?? "";
}

/** «$6,000 por mes», o «$6,000/mes» si es corta. Sin unidad, el precio como siempre; sin precio, null. */
export function precioConUnidad(
  precio: number | string | null | undefined,
  unidad: string | null | undefined,
  forma: Forma = "entera",
): string | null {
  const texto = formatPrice(precio);
  return texto === null ? null : texto + textoDeUnidad(unidad, forma);
}
