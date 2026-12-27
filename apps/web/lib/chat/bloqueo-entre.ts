import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Si alguna de las dos personas bloqueó a la otra. Con el cliente de servicio: cada quien solo puede leer los bloqueos
 * que hizo, y aquí cuenta también el que le hicieron. Lanza si no se puede saber.
 */
export async function hayBloqueoEntre(una: string, otra: string): Promise<boolean> {
  const { count, error } = await createAdminClient()
    .from("user_blocks")
    .select("blocker_id", { count: "exact", head: true })
    .in("blocker_id", [una, otra])
    .in("blocked_id", [una, otra]);
  if (error) throw error;
  return (count ?? 0) > 0;
}
