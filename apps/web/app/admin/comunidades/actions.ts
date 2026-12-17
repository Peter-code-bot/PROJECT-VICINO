"use server";

import * as Sentry from "@sentry/nextjs";
import { verificarOrganizadorSchema } from "@vicino/shared";
import { requireAdmin } from "@/lib/auth/require-admin";
import { enforce, writeRateLimit } from "@/lib/rate-limit";
import { revalidatePath } from "@/lib/revalidate-session";
import { traducirErrorComunidad } from "@/lib/comunidades/errores";

/**
 * Verifica (o quita la verificacion de) una comunidad como organizada por su
 * dueno. La RPC mira has_role(auth.uid(), 'admin') ella misma, asi que va con
 * el cliente de la sesion y no con el de servicio.
 */
export async function verificarComunidad(communityId: string, verificar: boolean) {
  let ctx: Awaited<ReturnType<typeof requireAdmin>>;
  try {
    ctx = await requireAdmin();
  } catch {
    return { error: "No autorizado" };
  }
  const { supabase, user } = ctx;

  const rate = await enforce(writeRateLimit, `write:${user.id}`);
  if (!rate.ok) return { error: rate.error };

  const parsed = verificarOrganizadorSchema.safeParse({ communityId, verificar });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  }

  const { error } = await supabase.rpc("verificar_comunidad_organizador", {
    p_community_id: parsed.data.communityId,
    p_verificar: parsed.data.verificar,
  });
  if (error) {
    Sentry.captureException(error, {
      tags: { action: "verificar_comunidad_organizador" },
      contexts: { supabase: { code: error.code, details: error.details } },
    });
    return { error: traducirErrorComunidad(error) };
  }

  await revalidatePath("/admin/comunidades");
  await revalidatePath(`/comunidades/${parsed.data.communityId}`);
  return { success: true };
}
