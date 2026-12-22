"use server";

import * as Sentry from "@sentry/nextjs";
import { requireAdmin } from "@/lib/auth/require-admin";
import { assignRoleSchema, removeRoleSchema } from "@vicino/shared";
import { enforce, writeRateLimit } from "@/lib/rate-limit";
import { comprobarClaveDeSeguridad } from "@/lib/admin/clave-de-seguridad";
import { exigirSegundoFactor } from "@/lib/admin/exigir-segundo-factor";
import { createAdminClient } from "@/lib/supabase/admin";
import { traducirError } from "@/lib/errores/traducir";

export async function assignRole(userId: string, role: string, claveDeSeguridad?: string) {
  const { supabase, user } = await requireAdmin();

  // Aqui es donde se comprueba el segundo factor de los roles: el RPC de abajo
  // corre como service_role y no ve la sesion del admin.
  const factor = await exigirSegundoFactor(supabase);
  if (!factor.ok) return { error: factor.error };

  // La clave va antes de la cuota de escritura y de la validacion:
  // repartir el rol de admin es el movimiento mas caro del panel y no puede
  // depender de un clic suelto en una sesion abierta. Ver
  // lib/admin/clave-de-seguridad.ts.
  const clave = await comprobarClaveDeSeguridad(user.id, claveDeSeguridad, {
    supabase,
    accion: "assign_role",
  });
  if (!clave.ok) return { error: clave.error };

  const rate = await enforce(writeRateLimit, `write:${user.id}`);
  if (!rate.ok) return { error: rate.error };

  const parsed = assignRoleSchema.safeParse({ user_id: userId, role });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  }

  // El cliente privilegiado se crea sólo después de autenticar, comprobar
  // la segunda clave y validar los datos. El actor nunca viene del cliente;
  // el RPC vuelve a comprobar su rol actual dentro de la transacción.
  const { error } = await createAdminClient().rpc("admin_set_user_role_secure", {
    p_actor_id: user.id,
    p_user_id: parsed.data.user_id,
    p_role: parsed.data.role,
    p_grant: true,
  });
  if (error) return { error: traducirError(error, "No se pudo asignar el rol. Intenta de nuevo.", (e) => Sentry.captureException(e, { tags: { action: "assignRole" } })) };
  return { success: true };
}

export async function removeRole(userId: string, role: string, claveDeSeguridad?: string) {
  const { supabase, user } = await requireAdmin();

  const factor = await exigirSegundoFactor(supabase);
  if (!factor.ok) return { error: factor.error };

  const clave = await comprobarClaveDeSeguridad(user.id, claveDeSeguridad, {
    supabase,
    accion: "remove_role",
  });
  if (!clave.ok) return { error: clave.error };

  const rate = await enforce(writeRateLimit, `write:${user.id}`);
  if (!rate.ok) return { error: rate.error };

  const parsed = removeRoleSchema.safeParse({ user_id: userId, role });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  }

  // Mismo canal exclusivo de servidor; conserva el bloqueo del auto-retiro.
  const admin = createAdminClient();
  const { error } = await admin.rpc("admin_set_user_role_secure", {
    p_actor_id: user.id,
    p_user_id: parsed.data.user_id,
    p_role: parsed.data.role,
    p_grant: false,
  });
  if (error) return { error: traducirError(error, "No se pudo quitar el rol. Intenta de nuevo.", (e) => Sentry.captureException(e, { tags: { action: "removeRole" } })) };
  if (parsed.data.role === "admin") await quitarSegundoFactor(admin, parsed.data.user_id);
  return { success: true };
}

/**
 * Quien deja de ser admin ya no lo necesita: con él puesto, cada vez que entre
 * se le pediría un código. Si falla, el rol sigue quitado y la persona lo puede
 * quitar en /segundo-factor.
 */
async function quitarSegundoFactor(admin: ReturnType<typeof createAdminClient>, userId: string): Promise<void> {
  const { mfa } = admin.auth.admin;
  try {
    const { data, error } = await mfa.listFactors({ userId });
    if (error) throw error;
    for (const { id } of data.factors) {
      const { error: alQuitar } = await mfa.deleteFactor({ id, userId });
      if (alQuitar) throw alQuitar;
    }
  } catch (error) {
    Sentry.captureException(error, { tags: { action: "removeRole", paso: "segundo_factor" } });
  }
}
