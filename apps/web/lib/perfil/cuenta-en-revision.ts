import * as Sentry from "@sentry/nextjs";
import type { createClient } from "@/lib/supabase/server";
import { CORREO_DE_SOPORTE } from "@/lib/ayuda/preguntas";

export const CUENTA_SUSPENDIDA = `Tu cuenta está suspendida. Escríbenos a ${CORREO_DE_SOPORTE}.`;

/**
 * Si la cuenta de quien mira está en revisión. Solo se pregunta por la propia: `userId` sale de
 * la sesión. Si no se pudo leer, queda avisado y la página sale igual, sin ese aviso.
 */
export async function cuentaEnRevision(supabase: Awaited<ReturnType<typeof createClient>>, userId: string): Promise<boolean> {
  const { data, error } = await supabase.from("profiles").select("is_hidden").eq("id", userId).maybeSingle();
  if (error) Sentry.captureException(error, { tags: { action: "cuenta_en_revision" } });
  return data?.is_hidden === true;
}

/**
 * El aviso para quien no pudo guardar porque su cuenta está suspendida; null si fue por otra cosa. La base contesta lo
 * mismo (42501) a una cuenta suspendida y a un permiso que falta: solo entonces se mira la cuenta.
 */
export async function avisoDeSuspension(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
  error: { code: string },
): Promise<string | null> {
  if (error.code !== "42501") return null;
  return (await cuentaEnRevision(supabase, userId)) ? CUENTA_SUSPENDIDA : null;
}
