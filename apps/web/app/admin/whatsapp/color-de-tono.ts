import type { TonoDeEstado } from "@/lib/redes/estados-de-conexion";

const POR_ATENDER = "bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300";

/** De qué color sale el estado de una cuenta en /admin/whatsapp y /admin/redes. */
export const COLOR_DE_TONO: Record<TonoDeEstado, string> = {
  bien: "bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300",
  neutro: "bg-[color:var(--bg-elev-2)] text-[color:var(--fg-muted)]",
  en_curso: POR_ATENDER,
  atencion: POR_ATENDER,
  pausa: POR_ATENDER,
};
