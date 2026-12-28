import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Si alguna de las dos personas bloqueó a la otra. Con el cliente de servicio: cada quien solo puede leer los bloqueos
 * que hizo, y aquí cuenta también el que le hicieron. Lanza si no se puede saber: también si el conteo llega sin error
 * y sin número.
 */
export async function hayBloqueoEntre(una: string, otra: string): Promise<boolean> {
  const { count, error } = await createAdminClient()
    .from("user_blocks")
    .select("blocker_id", { count: "exact", head: true })
    .in("blocker_id", [una, otra])
    .in("blocked_id", [una, otra]);
  if (error) throw error;
  if (count === null) throw new Error("No se pudo saber si hay un bloqueo entre las dos cuentas");
  return count > 0;
}
