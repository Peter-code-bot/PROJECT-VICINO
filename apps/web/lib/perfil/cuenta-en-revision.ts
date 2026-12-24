import * as Sentry from "@sentry/nextjs";
import type { createClient } from "@/lib/supabase/server";

/**
 * Si la cuenta de quien mira está en revisión. Solo se pregunta por la propia: `userId` sale de
 * la sesión. Si no se pudo leer, queda avisado y la página sale igual, sin ese aviso.
 */
export async function cuentaEnRevision(supabase: Awaited<ReturnType<typeof createClient>>, userId: string): Promise<boolean> {
  const { data, error } = await supabase.from("profiles").select("is_hidden").eq("id", userId).maybeSingle();
  if (error) Sentry.captureException(error, { tags: { action: "cuenta_en_revision" } });
  return data?.is_hidden === true;
}
