"use server";

import * as Sentry from "@sentry/nextjs";
import { requireAdmin } from "@/lib/auth/require-admin";
import { approveVerificationSchema, rejectVerificationSchema, type FotosMostradas } from "@vicino/shared";
import { enforce, writeRateLimit } from "@/lib/rate-limit";

/**
 * Lo que devuelve PostgREST cuando falla una RPC, sin `any`.
 *
 * `code` es lo unico en lo que se puede decidir: el `message` es texto del
 * motor, cambia de version en version y no se le ensena a nadie.
 */
type ErrorDeRpc = { message?: string; code?: string; details?: string; hint?: string };

/**
 * impedir_revisar_verificacion_propia_trg (20260927110000): quien revisa es el
 * dueno de la solicitud. No es un fallo del sistema sino una regla, asi que no
 * va a Sentry; antes caia en el 42501 generico y el admin leia «vuelve a
 * entrar», que no tiene nada que ver.
 */
const CODIGO_REVISION_PROPIA = "VC403";

/**
 * La decision lleva lo que el panel enseno (las fotos, el tipo de documento y la
 * universidad) y la base lo compara antes de decidir (20261228000600). Si algo ya
 * no es igual no cambia nada y contesta este codigo, con el motivo en HINT.
 * Tampoco es un fallo del sistema.
 */
const CODIGO_CONFLICTO = "PT409";

const MENSAJE_DE_CONFLICTO: Record<string, string> = {
  fotos_cambiaron: "Los datos de esta solicitud cambiaron. Recarga la página para ver los nuevos.",
  foto_sin_mostrar:
    "No se pudo comprobar alguna de las fotos. Recarga la página y míralas antes de aprobar.",
  ya_decidida: "Esa verificación ya está decidida. Recarga la página.",
};

/** Lo que la base contesta como regla: se le dice a quien decide y no va a Sentry. */
const esRegla = (error: ErrorDeRpc) =>
  error.code === CODIGO_REVISION_PROPIA || error.code === CODIGO_CONFLICTO;

/**
 * El mensaje que ve la persona, NO el de Postgres.
 *
 * El rechazo devolvia `error.message` tal cual, y debajo del boton de
 * confirmar aparecia «permission denied for table seller_verification»: un
 * texto que no dice que hacer, nombra una tabla interna y apunta a RLS cuando
 * el fallo real era un GRANT de columna ausente. Es el mismo error de
 * diagnostico que ya se pago con `modo_precio` en vender/actions.ts.
 */
function mensajeDeVeredicto(error: ErrorDeRpc, verbo: "aprobar" | "rechazar"): string {
  switch (error.code) {
    case CODIGO_REVISION_PROPIA:
      return "No puedes aprobar ni rechazar tu propia verificación. Pídesela a otro administrador: el panel es solo de administradores.";
    case CODIGO_CONFLICTO:
      return MENSAJE_DE_CONFLICTO[error.hint ?? ""] ?? "Esa verificación cambió. Recarga la página.";
    case "42501":
      return "Tu sesión no tiene permiso de revisión. Vuelve a entrar con tu cuenta de administrador.";
    case "P0002":
      return "Esa verificación ya no está en la cola. Recarga la página.";
    case "22023":
      return "Los datos de esa verificación no cuadran. Recarga la página e inténtalo otra vez.";
    case "23514":
      // El trigger guard_verification_approval (20260826230000) exige las tres
      // imagenes para aprobar. Sin este caso, el admin leia un 23514 crudo.
      return "A esa solicitud le faltan documentos, así que no se puede aprobar. Pide que se suban los tres.";
    case "PGRST202":
      return `No se pudo ${verbo} la verificación: falta una actualización del servidor. Ya lo estamos revisando.`;
    default:
      return `No se pudo ${verbo} la verificación. Inténtalo de nuevo en un momento.`;
  }
}

/** `fotos` es lo que se enseno en la tarjeta: lo arma page.tsx. */
export async function approveVerification(
  verificationId: string,
  userId: string,
  fotos: FotosMostradas,
) {
  let supabase: Awaited<ReturnType<typeof requireAdmin>>["supabase"];
  let user: Awaited<ReturnType<typeof requireAdmin>>["user"];
  try {
    const ctx = await requireAdmin();
    supabase = ctx.supabase;
    user = ctx.user;
  } catch {
    return { error: "No autorizado" };
  }

  const rate = await enforce(writeRateLimit, `write:${user.id}`);
  if (!rate.ok) return { error: rate.error };

  const parsed = approveVerificationSchema.safeParse({
    verification_id: verificationId,
    user_id: userId,
    fotos,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  }

  // Una sola transaccion: compara lo que se enseno y escribe el veredicto, la
  // insignia, los puntos y la fila de audit_log. Aqui no se escribe otra.
  const { error: rpcError } = await supabase.rpc("aprobar_verificacion_con_fotos", {
    p_verification_id: parsed.data.verification_id,
    p_user_id: parsed.data.user_id,
    p_fotos: parsed.data.fotos,
  });

  if (rpcError) {
    if (!esRegla(rpcError)) {
      Sentry.captureException(rpcError, {
        tags: { action: "approveVerification", step: "rpc_call" },
        contexts: {
          verification: { id: parsed.data.verification_id },
          supabase: {
            code: (rpcError as ErrorDeRpc).code,
            details: (rpcError as ErrorDeRpc).details,
          },
        },
      });
    }
    // El `message` del motor se queda en Sentry, que es donde sirve. Al admin
    // se le dice que paso y que hacer.
    return { error: mensajeDeVeredicto(rpcError as ErrorDeRpc, "aprobar") };
  }

  // Notificacion fuera del RPC atomico: no es estado canonico mutable, un
  // fallo aqui no causa divergencia. Va por notify_user_as_staff (SECURITY
  // DEFINER, valida admin o moderator con has_role) porque notifications NO
  // tiene policy de INSERT: el insert directo moria con 42501 y el vendedor
  // nunca se enteraba. Migracion: 20260826080000_lock_down_create_notification.
  // supabase-js no lanza en error de PostgREST — el try/catch anterior era
  // codigo muerto, hay que leer `error`.
  const { error: notifError } = await supabase.rpc("notify_user_as_staff", {
    p_user_id: parsed.data.user_id,
    p_tipo: "trust_upgrade",
    p_titulo: "¡Identidad verificada!",
    p_mensaje:
      "Tu identidad ha sido verificada. Ganaste 30 puntos de confianza.",
    p_data: { verification_id: parsed.data.verification_id },
  });

  if (notifError) {
    Sentry.captureException(notifError, {
      tags: { action: "approveVerification", step: "post_rpc_notification" },
      contexts: {
        verification: { id: parsed.data.verification_id },
        supabase: {
          code: (notifError as { code?: string }).code,
          details: (notifError as { details?: string }).details,
        },
      },
    });
    // NO abortar — el approval ya fue atomico en el RPC.
  }

  return { success: true };
}

/** `fotos` es lo que se enseno en la tarjeta: lo arma page.tsx. */
export async function rejectVerification(
  verificationId: string,
  note: string,
  fotos: FotosMostradas,
) {
  let supabase: Awaited<ReturnType<typeof requireAdmin>>["supabase"];
  let user: Awaited<ReturnType<typeof requireAdmin>>["user"];
  try {
    const ctx = await requireAdmin();
    supabase = ctx.supabase;
    user = ctx.user;
  } catch {
    return { error: "No autorizado" };
  }

  const rate = await enforce(writeRateLimit, `write:${user.id}`);
  if (!rate.ok) return { error: rate.error };

  const parsed = rejectVerificationSchema.safeParse({
    verification_id: verificationId,
    note: note ?? "",
    fotos,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  }

  // Se lee el dueno ANTES del rechazo porque despues hace falta para avisarle.
  const { data: ver } = await supabase
    .from("seller_verification")
    .select("user_id")
    .eq("id", parsed.data.verification_id)
    .single();

  // La nota se normaliza aqui y no solo en la base: asi el aviso que recibe el
  // vendedor y lo que queda guardado dicen exactamente lo mismo.
  const nota = parsed.data.note.trim() || null;

  // Va por la RPC y no con un UPDATE: reviewed_at y reviewer_note son el
  // veredicto y `authenticated`, que tambien es el rol de un admin ante Postgres,
  // no los puede escribir (20260826301000). Compara lo que se enseno, rechaza y
  // escribe su fila de audit_log en una sola transaccion.
  // `p_note` viaja como cadena y no como null porque el codegen de Supabase
  // NO declara nulables los argumentos de una RPC: el tipo generado dice
  // `p_note: string`. No cambia el dato guardado — la funcion hace
  // nullif(btrim(coalesce(p_note,'')),''), asi que la cadena vacia queda NULL
  // en reviewer_note igual que un null.
  const { error: rpcError } = await supabase.rpc("rechazar_verificacion_con_fotos", {
    p_verification_id: parsed.data.verification_id,
    p_note: nota ?? "",
    p_fotos: parsed.data.fotos,
  });

  if (rpcError) {
    if (!esRegla(rpcError)) {
      Sentry.captureException(rpcError, {
        tags: { action: "rejectVerification", step: "rpc_call" },
        contexts: {
          verification: { id: parsed.data.verification_id },
          supabase: { code: rpcError.code, details: rpcError.details },
        },
      });
    }
    return { error: mensajeDeVeredicto(rpcError, "rechazar") };
  }

  // Avisar al vendedor. Via notify_user_as_staff (SECURITY DEFINER, valida
  // admin o moderator) porque notifications NO tiene policy de INSERT: el
  // insert directo moria con 42501 y el rechazo nunca llegaba a quien lo
  // recibio. Migracion: 20260826080000_lock_down_create_notification.
  if (!ver?.user_id) {
    Sentry.captureException(
      new Error("rejectVerification: verificacion sin user_id, no se notifico"),
      {
        tags: { action: "rejectVerification", step: "notification_skipped" },
        contexts: { verification: { id: parsed.data.verification_id } },
      },
    );
  } else {
    const { error: notifError } = await supabase.rpc("notify_user_as_staff", {
      p_user_id: ver.user_id,
      p_tipo: "trust_upgrade",
      p_titulo: "Verificación rechazada",
      p_mensaje: nota
        ? `Tu verificación fue rechazada: ${nota}. Puedes intentar de nuevo.`
        : "Tu verificación fue rechazada. Puedes intentar de nuevo.",
      p_data: { verification_id: parsed.data.verification_id },
    });

    if (notifError) {
      Sentry.captureException(notifError, {
        tags: { action: "rejectVerification", step: "notification" },
        contexts: {
          verification: { id: parsed.data.verification_id },
          supabase: {
            code: (notifError as { code?: string }).code,
            details: (notifError as { details?: string }).details,
          },
        },
      });
      // NO abortar — el rechazo ya quedo escrito en seller_verification.
    }
  }

  return { success: true };
}
