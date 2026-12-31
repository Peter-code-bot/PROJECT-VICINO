"use server";

import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { createPurchaseRequestSchema } from "@vicino/shared";
import { createClient } from "@/lib/supabase/server";
import { traducirError } from "@/lib/errores/traducir";
import { avisoDeSuspension } from "@/lib/perfil/cuenta-en-revision";
import { isKnownRequestRejection, type RequestClosingResult, type RequestCreationResult } from "@/lib/solicitudes/request-creation";
import { enforce, writeRateLimit } from "@/lib/rate-limit";
import { IMAGE_OUTPUT_MAX_BYTES } from "@/lib/media/product-media-policy";
import { readStoredMedia } from "@/lib/media/read-stored-media";
import { validateImageOutput } from "@/lib/media/validate-image-output.server";

export async function createPurchaseRequest(input: unknown): Promise<RequestCreationResult> {
  const parsed = createPurchaseRequestSchema.safeParse(input);
  if (!parsed.success) return { status: "rejected", message: parsed.error.issues.at(0)?.message ?? "Revisa tu solicitud" };
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return { status: "rejected", message: "Inicia sesión para publicar" };
    const rate = await enforce(writeRateLimit, `write:${user.id}`);
    if (!rate.ok) return { status: "rejected", message: rate.error };
    const request = parsed.data;
    if (request.request_image_url) {
      const image = new URL(request.request_image_url);
      const origin = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).origin;
      if (image.origin !== origin || !image.pathname.startsWith(`/storage/v1/object/public/product-media/${user.id}/solicitudes-${request.operation_id}.`)) {
        return { status: "rejected", message: "La imagen de referencia no es válida" };
      }
      // La foto llega preparada por el formulario, con la forma de las fotos de
      // una publicación (lib/solicitudes/preparar-foto.ts). Aquí se comprueba
      // sobre el archivo guardado, igual que la galería al publicar.
      try {
        await validateImageOutput(await readStoredMedia(request.request_image_url, IMAGE_OUTPUT_MAX_BYTES));
      } catch {
        return { status: "rejected", message: "La imagen de referencia no es válida" };
      }
    }
    const { data, error } = await supabase.rpc("create_purchase_request_v2", {
      operation_id: request.operation_id, request_title: request.request_title,
      request_lat: request.request_lat, request_lng: request.request_lng, category_slugs: request.category_slugs,
      request_description: request.request_description || undefined, request_budget: request.request_budget ?? undefined,
      request_image_url: request.request_image_url ?? undefined, expiry_hours: request.expiry_hours,
    });
    // El tope por cuenta que lleva la base: no guardó nada, así que se puede volver a intentar.
    if (error?.code === "PT429") return { status: "rejected", message: "Publicaste muchas solicitudes seguidas. Espera un minuto e intenta de nuevo." };
    if (error && isKnownRequestRejection(error.code)) {
      return { status: "rejected", message: error.code === "22023" && error.details !== "foto"
        ? "Revisa las categorías y elige una ubicación dentro de la zona donde VICINO opera."
        : error.code === "42501" ? (await avisoDeSuspension(supabase, user.id, error)) ?? "Tu cuenta no puede publicar esta solicitud."
        : "No se pudo publicar la solicitud. Revisa los datos e intenta de nuevo." };
    }
    if (error || data !== request.operation_id) return { status: "uncertain", message: "No pudimos confirmar la publicación. Reintenta para comprobar la misma solicitud." };
    return { status: "success", id: data };
  } catch {
    return { status: "uncertain", message: "No pudimos confirmar la publicación. Reintenta para comprobar la misma solicitud." };
  }
}

/** Cierra la solicitud propia. Las ofertas que ya tiene se quedan. */
export async function closePurchaseRequest(input: unknown): Promise<RequestClosingResult> {
  const noSePudo = "No pudimos cerrar tu solicitud. Intenta de nuevo.";
  const noSeSabe = "No sabemos si se cerró. Revisa tu conexión y vuelve a intentarlo.";
  const reportar = (error: unknown) => Sentry.captureException(error, { tags: { action: "closePurchaseRequest" } });
  const { data: id } = z.uuid().safeParse(input);
  if (!id) return { error: noSePudo };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "No pudimos comprobar tu sesión. Revisa tu conexión o vuelve a entrar." };
  const rate = await enforce(writeRateLimit, `write:${user.id}`);
  if (!rate.ok) return { error: rate.error };

  const { data: cerradas, error } = await supabase
    .from("purchase_requests")
    .update({ status: "closed" })
    .eq("id", id)
    .eq("buyer_id", user.id)
    .eq("status", "open")
    .select("id");
  if (error?.code === "42501") return { error: "Tu cuenta no puede cerrar esta solicitud." };
  if (error) return { error: traducirError(error, isKnownRequestRejection(error.code) ? noSePudo : noSeSabe, reportar) };
  if (cerradas.length === 1) return { status: "closed" };

  // No cambió ninguna fila. Casi siempre es otro toque, o el de antes, que sí llegó.
  const { data: actual, error: lectura } = await supabase
    .from("purchase_requests")
    .select("status")
    .eq("id", id)
    .eq("buyer_id", user.id)
    .maybeSingle();
  if (lectura) return { error: traducirError(lectura, noSeSabe, reportar) };
  // En otra pestaña pudo entrar otra cuenta.
  if (!actual) return { status: "not_open", message: "No encontramos tu solicitud. Actualizamos la página." };
  if (actual.status === "closed") return { status: "not_open", message: "Tu solicitud ya estaba cerrada." };
  if (actual.status === "expired") return { status: "not_open", message: "Tu solicitud ya venció." };
  return { error: noSePudo };
}
