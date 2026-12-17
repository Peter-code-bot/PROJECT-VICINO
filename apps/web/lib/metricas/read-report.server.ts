import "server-only";
import { createClient } from "@/lib/supabase/server";
import { readBehaviorReport } from "./read-report";

export function behaviorReadEnabled() { return process.env.VICINO_BEHAVIOR_READ_ENABLED === "true"; }

export async function loadBehaviorReport(scope: "vendedor" | "admin", days: 7 | 30) {
  if (!behaviorReadEnabled()) return { estado: "desactivado" } as const;
  try {
    const client = await createClient();
    let userId: string | undefined;
    return readBehaviorReport({
      authenticated: async () => {
        const { data, error } = await client.auth.getUser();
        userId = !error ? data.user?.id : undefined;
        return Boolean(userId);
      },
      authorized: async role => {
        if (!userId) return false;
        if (role === "admin") {
          const { data, error } = await client.from("user_roles").select("role").eq("user_id", userId).eq("role", "admin").maybeSingle();
          return !error && Boolean(data);
        }
        const { data, error } = await client.from("profiles").select("es_vendedor, is_hidden").eq("id", userId).maybeSingle();
        return !error && data?.es_vendedor === true && data.is_hidden === false;
      },
      secondFactor: async () => {
        // Decision D-SEC-ADM-03 / SEC-ADM-06: mientras las tarjetas agregadas de
        // /admin y /admin/estadisticas operan en aal1 (20261214220000), la
        // telemetria conductual detallada exige deliberadamente aal2 hasta
        // activar MFA TOTP individual por administrador (Fase 2).
        const { data, error } = await client.auth.mfa.getAuthenticatorAssuranceLevel();
        return !error && data?.currentLevel === "aal2";
      },
      read: (name, days) => Promise.resolve(client.rpc(name, { p_dias: days })),
    }, scope, days, true);

  } catch { return { estado: "error" } as const; }
}
