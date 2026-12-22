"use server";

import { revalidatePath } from "@/lib/revalidate-session";
import * as Sentry from "@sentry/nextjs";
import { requireAdmin } from "@/lib/auth/require-admin";
import { avisoDeSegundoFactor, exigirSegundoFactor } from "@/lib/admin/exigir-segundo-factor";
import { resolveDisputeSchema } from "@vicino/shared";
import { enforce, writeRateLimit } from "@/lib/rate-limit";

type ResolveDisputeArgs = {
  disputeId: string;
  decision: string;
  nota: string;
};

export async function resolveDispute(args: ResolveDisputeArgs) {
  let supabase: Awaited<ReturnType<typeof requireAdmin>>["supabase"];
  let userId: string;
  try {
    const ctx = await requireAdmin();
    supabase = ctx.supabase;
    userId = ctx.user.id;
  } catch {
    return { error: "No autorizado" };
  }

  const factor = await exigirSegundoFactor(supabase);
  if (!factor.ok) return { error: factor.error };

  const rate = await enforce(writeRateLimit, `write:${userId}`);
  if (!rate.ok) return { error: rate.error };

  const parsed = resolveDisputeSchema.safeParse({
    dispute_id: args.disputeId,
    decision: args.decision,
    nota: args.nota,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  }

  // RPC transaccional: UPDATE disputes + INSERT audit_log en una sola transaccion.
  // El `as any` que habia aqui era un TODO cumplido: decia "temporal hasta
  // regenerar los tipos", y los tipos ya estan regenerados — resolve_dispute_admin
  // aparece en database.types.ts con su firma. Apagar el generic para una
  // llamada es peor que no tenerlo: quita justo la comprobacion en el sitio
  // donde el nombre del parametro decide si la resolucion se escribe o no.
  const { error } = await supabase.rpc("resolve_dispute_admin", {
    p_dispute_id: parsed.data.dispute_id,
    p_decision: parsed.data.decision,
    p_nota: parsed.data.nota,
  });

  if (error) {
    const avisoDeLaBase = avisoDeSegundoFactor(error);
    if (avisoDeLaBase) return { error: avisoDeLaBase };

    // Log to Sentry without leaking the full error.message (may contain
    // PII from the RPC payload). Only the supabase code is safe to ship
    // as structured context. Follow-up MP07 #11 firma.
    Sentry.captureException(error, {
      tags: { action: "resolveDispute" },
      contexts: {
        dispute: { id: parsed.data.dispute_id },
        supabase: { code: (error as { code?: string }).code },
      },
    });
    const msg = String(error.message ?? "");
    if (msg.includes("dispute not found or already resolved")) {
      return { error: "Esta disputa ya se resolvió o ya no existe. Recarga la página." };
    }
    if (msg.includes("forbidden") || msg.includes("unauthenticated")) {
      return { error: "No autorizado" };
    }
    if (msg.includes("invalid decision")) {
      return { error: "Decisión inválida" };
    }
    return { error: "No se pudo resolver la disputa. Intenta de nuevo." };
  }

  await revalidatePath("/admin/disputes");
  return { success: true };
}
