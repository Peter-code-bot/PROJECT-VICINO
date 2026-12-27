import type { Fila } from "./supabase-falso";

const PASA: Record<string, (valor: unknown, contra: string) => boolean> = {
  eq: (valor, contra) => String(valor) === contra,
  gt: (valor, contra) => Number(valor) > Number(contra),
  not: (valor, contra) => contra !== "is.null" || valor !== null,
};

/**
 * Una tabla de crearSupabaseFalso que contesta mas como la base: solo las filas que pasan los filtros (los de arriba;
 * los demas no se miran) y, de cada una, solo las columnas que se piden.
 */
export const conFiltros = (filas: Fila[]) => ({ searchParams }: URL): Fila[] => {
  const pedidas = searchParams.get("select") ?? "";
  return filas
    .filter((fila) =>
      [...searchParams].every(([columna, filtro]) => {
        const [operador = "", ...contra] = filtro.split(".");
        return !(columna in fila) || (PASA[operador]?.(fila[columna], contra.join(".")) ?? true);
      }),
    )
    .map((fila) => Object.fromEntries(Object.entries(fila).filter(([columna]) => pedidas.includes(columna))));
};
