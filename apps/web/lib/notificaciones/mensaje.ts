import { TRUST_LEVELS } from "@vicino/shared";
import { esNivel } from "@/lib/perfil/confianza";

/**
 * Lo que se lee de un aviso en la campana. El de subir de nivel se guarda ya
 * redactado; si no lleva el nombre que ese nivel tiene hoy en pantalla, se dice
 * con el de hoy, que es el mismo que se ve en el perfil.
 */
export function mensajeDelAviso(aviso: { tipo: string; mensaje: string }, data: Record<string, unknown>): string {
  const nivel = data.new_level;
  if (aviso.tipo !== "trust_upgrade" || !esNivel(nivel)) return aviso.mensaje;
  const { label } = TRUST_LEVELS[nivel];
  return aviso.mensaje.includes(label) ? aviso.mensaje : `Ahora eres ${label}`;
}
