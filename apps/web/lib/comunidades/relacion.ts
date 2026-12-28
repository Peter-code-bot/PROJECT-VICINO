import type { EstadoRelacion } from "@/components/comunidades/join-button";
import type { ComunidadCercana } from "./tipos";

/** La lista con lo que cambió en una de sus comunidades: entré, pedí entrar o cancelé la solicitud. */
export function conRelacion(
  lista: readonly ComunidadCercana[],
  id: string,
  estado: EstadoRelacion,
): ComunidadCercana[] {
  return lista.map((c) =>
    c.id === id
      ? {
          ...c,
          soy_miembro: estado.soy_miembro,
          mi_rol: estado.mi_rol ?? "",
          solicitud_pendiente: estado.solicitud_pendiente,
          miembros_count: estado.miembros_count,
        }
      : c,
  );
}
