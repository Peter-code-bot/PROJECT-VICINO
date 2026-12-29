import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import * as Sentry from "@sentry/nextjs";
import { enforce, adminSecurityRateLimit } from "@/lib/rate-limit";
import { frenoEnMemoria } from "@/lib/freno-en-memoria";

/**
 * Segunda llave para los movimientos criticos del panel de admin.
 *
 * Exige ADMIN_SECURITY_PASSWORD en el entorno, compara resúmenes SHA-256
 * (32 bytes fijos, sin filtrar longitud) con timingSafeEqual, combina freno en
 * memoria + Redis (fail-closed en produccion para admin-seguridad:) + conteo
 * persistente en audit_log y registra cada intento fallido sin PII.
 *
 * El tope cuenta fallos: cada intento se gasta antes de comparar, para que una
 * rafaga simultanea no lo salte, y se devuelve si la clave era la correcta.
 */

const TOPE_INTENTOS = 10;
const VENTANA_MS = 15 * 60_000;
/** Lo que se le tolera al reloj de la base si va por delante del nuestro. */
const MARGEN_RELOJ_MS = 60_000;

const suelo = frenoEnMemoria({ tope: TOPE_INTENTOS, ventanaMs: VENTANA_MS });

export type ResultadoClave = { ok: true } | { ok: false; error: string };

export interface AuditSupabaseLike {
  from: (table: "audit_log") => unknown;
}

export interface OpcionesClaveDeSeguridad {
  supabase?: AuditSupabaseLike;
  accion?: string;
}

type AuditSelectBuilder = {
  select: (cols: string, opts: { count: "exact" }) => {
    eq: (col: string, val: string) => {
      eq: (col2: string, val2: string) => {
        gte: (col3: string, val3: string) => {
          lte: (col4: string, val4: string) => {
            limit: (filas: number) => PromiseLike<{ count: number | null; error: unknown }>;
          };
        };
      };
    };
  };
  insert: (fila: {
    actor_id: string;
    action: string;
    target_type: string;
    target_id: string;
    metadata: Record<string, unknown>;
  }) => PromiseLike<{ error: unknown }>;
};

function emitirAlertaSeguridad(
  adminId: string,
  accion: string,
  reason: "invalid_key" | "rate_limited",
): void {
  console.warn(
    "[security]",
    JSON.stringify({
      type: "admin_security_key_failed",
      userId: adminId,
      action: accion,
      reason,
      timestamp: new Date().toISOString(),
    }),
  );
}

function resumenSha256(valor: string): Buffer {
  return createHash("sha256").update(valor, "utf8").digest();
}

/** La clave era correcta: el intento que se gasto antes de comparar no cuenta. */
async function devolverIntento(cubeta: string, gastadoEn: number): Promise<void> {
  suelo.devolver(cubeta, gastadoEn);
  try {
    // rate negativo: @upstash/ratelimit resta de la ventana en vez de sumar.
    await adminSecurityRateLimit?.limit(cubeta, { rate: -1 });
  } catch (error) {
    // Sin devolver, el intento caduca solo a los 15 minutos. No invalida la clave.
    console.warn("[rate-limit] no se pudo devolver el intento de admin-seguridad:", error);
  }
}

export async function comprobarClaveDeSeguridad(
  adminId: string,
  clave: string | undefined | null,
  opciones?: OpcionesClaveDeSeguridad,
): Promise<ResultadoClave> {
  const accion = opciones?.accion ?? "admin_action";
  const esperada = process.env.ADMIN_SECURITY_PASSWORD;
  if (!esperada) {
    return {
      ok: false,
      error:
        "Falta configurar la clave de seguridad del panel (ADMIN_SECURITY_PASSWORD). Pídela a Pedro antes de continuar.",
    };
  }

  const cubeta = `admin-seguridad:${adminId}`;
  const ahora = Date.now();
  if (!suelo.permitir(cubeta, ahora)) {
    emitirAlertaSeguridad(adminId, accion, "rate_limited");
    return { ok: false, error: "Demasiados intentos. Espera unos minutos." };
  }

  const rate = await enforce(adminSecurityRateLimit, cubeta);
  if (!rate.ok) {
    emitirAlertaSeguridad(adminId, accion, "rate_limited");
    return { ok: false, error: rate.error };
  }

  const clienteAudit = opciones?.supabase;
  const tablaPreview = clienteAudit ? (clienteAudit.from("audit_log") as Partial<AuditSelectBuilder>) : null;
  const auditCapaz = Boolean(
    tablaPreview && typeof tablaPreview.select === "function" && typeof tablaPreview.insert === "function",
  );

  if (auditCapaz && clienteAudit) {
    // Sin head: true, un fallo llega siempre con su motivo. Y un conteo que no llego no es cero.
    const { count, error: countError } = await (clienteAudit.from("audit_log") as AuditSelectBuilder)
      .select("id", { count: "exact" })
      .eq("actor_id", adminId)
      .eq("action", "admin_security_key_failed")
      .gte("created_at", new Date(ahora - VENTANA_MS).toISOString())
      .lte("created_at", new Date(ahora + MARGEN_RELOJ_MS).toISOString())
      .limit(1);

    if ((countError || count === null) && process.env.VERCEL_ENV === "production") {
      Sentry.captureException(countError ?? new Error("conteo nulo"), { tags: { action: "audit_log@clave_de_seguridad" } });
      return {
        ok: false,
        error: "No pudimos verificar el historial de intentos de seguridad. Intenta de nuevo en unos minutos.",
      };
    }

    if ((count ?? 0) >= TOPE_INTENTOS) {
      emitirAlertaSeguridad(adminId, accion, "rate_limited");
      return { ok: false, error: "Demasiados intentos. Espera unos minutos." };
    }
  }

  if (typeof clave !== "string" || clave.length === 0) {
    return { ok: false, error: "Escribe la clave de seguridad para confirmar." };
  }

  const digestRecibida = resumenSha256(clave);
  const digestEsperada = resumenSha256(esperada);
  if (!timingSafeEqual(digestRecibida, digestEsperada)) {
    emitirAlertaSeguridad(adminId, accion, "invalid_key");
    if (auditCapaz && clienteAudit) {
      const { error: insertError } = await (clienteAudit.from("audit_log") as AuditSelectBuilder).insert({
        actor_id: adminId,
        action: "admin_security_key_failed",
        target_type: "admin_security_key",
        target_id: adminId,
        metadata: { attempted_action: accion },
      });
      if (insertError) {
        console.warn("[security] no se pudo guardar admin_security_key_failed en audit_log");
      }
    }
    return { ok: false, error: "Clave de seguridad incorrecta." };
  }

  await devolverIntento(cubeta, ahora);
  return { ok: true };
}
