/**
 * La llama el trigger `report-notifier` al guardar una fila en `reports`.
 *
 * Recibe POST con payload { type, table, record, old_record } cuando
 * Supabase detecta INSERT/UPDATE/DELETE en public.reports. Aquí solo
 * actuamos sobre INSERT.
 *
 * Behavior:
 *   - Comprueba que la mando la base: la firma del cuerpo con su hora
 *     (x-webhook-signature y x-webhook-timestamp) o el secreto
 *     (x-webhook-secret). Con cualquiera de las dos basta.
 *   - Si reason === 'child_safety' → email URGENTE inmediato (sin digest y con
 *     su propia cuota, por minuto y por lo reportado).
 *   - Si recientemente (5 min) ya se enviaron >5 emails → coalesce:
 *     1 email "burst" y los siguientes en la ventana se omiten.
 *   - Resto → email normal inmediato.
 *
 * Limitaciones:
 *   - El estado del burst es in-memory por isolate. Distintos isolates
 *     tienen contadores independientes. Aceptable a escala MVP.
 *   - Si el email falla la respuesta sigue siendo 200: notify_report_created
 *     dispara con net.http_post, que no reintenta ni lee el status, y el
 *     reporte ya quedó en la BD. El body lleva `emailed: false` y el fallo
 *     va a Sentry; un child_safety sin email se captura con level "fatal".
 *   - La base manda la firma y el secreto desde 20261231006200. Cuando se vea
 *     que las firmas llegan bien, la base deja de mandar el secreto y aqui se
 *     quita la segunda forma.
 *
 * Lo llama el trigger report-notifier (notify_report_created), que crean las
 * migraciones y que lee el secreto de Vault. Ver docs/moderation-setup.md 2.5.
 */

import { createHash, timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { REPORT_TARGET_TYPES } from "@vicino/shared";
import { check, getClientIp, reportIpRateLimit, reportUrgenteRateLimit } from "@/lib/rate-limit";
import * as Sentry from "@sentry/nextjs";
import { sendAdminEmail, escapeHtml } from "@/lib/email/resend";
import { firmaWebhookValida } from "@/lib/whatsapp/firma";
import { z } from "zod";

const webhookEnvelopeSchema = z.object({
  type: z.enum(["INSERT", "UPDATE", "DELETE"]),
  table: z.string().min(1),
  schema: z.string().optional().default("public"),
  record: z.unknown().nullable().optional(),
  old_record: z.unknown().nullable().optional(),
});

// La fila trae mas columnas y zod descarta las que no estan aqui. Quien reporto
// se queda fuera a proposito: se ve en el panel, no en un correo.
const reportRecordSchema = z.object({
  id: z.string().min(1),
  target_type: z.enum(REPORT_TARGET_TYPES),
  target_id: z.string().min(1),
  reason: z.string().min(1),
  description: z.string().nullable().optional().default(null),
  status: z.string().optional().default("pending"),
  created_at: z.string().min(1),
});

type ReportRecord = z.infer<typeof reportRecordSchema>;

function secretosIguales(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb);
}

/** Lo que puede tardar en llegar un aviso firmado. */
const VIGENCIA_DE_LA_FIRMA_MS = 5 * 60 * 1000;
/** Un reporte pesa unos cientos de bytes. Solo para quien llega sin el secreto. */
const LIMITE_FIRMADO_BYTES = 64 * 1024;

/** El HMAC-SHA256 de «hora.cuerpo», como lo escribe notify_report_created. La hora, en segundos. */
function firmaVigente(cuerpo: string, hora: string | null, firma: string | null, secreto: string): boolean {
  if (!hora || !/^\d{10}$/.test(hora)) return false;
  if (Math.abs(Date.now() - Number(hora) * 1000) > VIGENCIA_DE_LA_FIRMA_MS) return false;
  return firmaWebhookValida(`${hora}.${cuerpo}`, firma, secreto);
}

// In-memory burst tracker — per isolate
const recentEmails: number[] = []; // timestamps en ms
const DIGEST_THRESHOLD = 5;
const DIGEST_WINDOW_MS = 5 * 60 * 1000;

function pruneRecent(now: number): void {
  while (recentEmails.length > 0 && recentEmails[0]! < now - DIGEST_WINDOW_MS) {
    recentEmails.shift();
  }
}

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "https://vicinomarket.com";

function adminLink(reportId: string): string {
  return `${SITE_URL}/admin/moderation?focus=${encodeURIComponent(reportId)}`;
}

function renderNormalEmail(record: ReportRecord): { subject: string; html: string } {
  return {
    subject: `[VICINO] Nuevo reporte: ${record.target_type} — ${record.reason}`,
    html: `
      <h2>Nuevo reporte recibido</h2>
      <ul>
        <li><strong>Target:</strong> ${escapeHtml(record.target_type)} / <code>${escapeHtml(record.target_id)}</code></li>
        <li><strong>Razón:</strong> ${escapeHtml(record.reason)}</li>
        <li><strong>Descripción:</strong> ${escapeHtml(record.description) || "<em>(sin descripción)</em>"}</li>
        <li><strong>Fecha:</strong> ${escapeHtml(record.created_at)}</li>
      </ul>
      <p><a href="${adminLink(record.id)}">Ver en panel admin →</a></p>
      <hr/>
      <p style="font-size: 12px; color: #666;">Este email se envió automáticamente. Para mensajes (target_type=message), accede al panel admin para leer el contenido completo — la conversación NO se incluye en este email por privacidad.</p>
    `,
  };
}

function renderUrgentEmail(record: ReportRecord): { subject: string; html: string } {
  return {
    subject: `[VICINO][🚨 CRÍTICO] Reporte de seguridad infantil — ${record.target_type}`,
    html: `
      <h1 style="color: #c00;">⚠️ ACCIÓN INMEDIATA REQUERIDA</h1>
      <p>Se recibió un reporte con motivo <strong>child_safety</strong>.</p>
      <ul>
        <li><strong>Target:</strong> ${escapeHtml(record.target_type)} / <code>${escapeHtml(record.target_id)}</code></li>
        <li><strong>Descripción:</strong> ${escapeHtml(record.description) || "<em>(sin descripción)</em>"}</li>
        <li><strong>Fecha:</strong> ${escapeHtml(record.created_at)}</li>
      </ul>
      <p><strong>Comprueba en el panel si ya está oculto.</strong> No siempre se
      oculta solo: una cuenta, por ejemplo, la suspende un admin.</p>
      <p>Conforme a T&C sección 14 y Aviso de Privacidad sección 8, este reporte
      requiere denuncia ante <strong>Policía Cibernética / FGR</strong>.
      Una vez presentada la denuncia, registra <code>authority_notified_at</code> y
      <code>authority_notification_reference</code> en la tabla
      <code>critical_reports</code> vía panel admin.</p>
      <p><a href="${adminLink(record.id)}">Ver en panel admin →</a></p>
    `,
  };
}

function renderBurstEmail(record: ReportRecord, count: number): { subject: string; html: string } {
  return {
    subject: `[VICINO][⚠️] Ráfaga de reportes detectada (${count}+ en 5 min)`,
    html: `
      <h2>Ráfaga de reportes detectada</h2>
      <p>Se han recibido <strong>${count} reportes en los últimos 5 minutos</strong>.
      Para evitar saturación de tu inbox, los siguientes reportes en esta ventana
      se omiten temporalmente — revisa el panel admin.</p>
      <p>Último reporte:</p>
      <ul>
        <li><strong>Target:</strong> ${escapeHtml(record.target_type)} / <code>${escapeHtml(record.target_id)}</code></li>
        <li><strong>Razón:</strong> ${escapeHtml(record.reason)}</li>
      </ul>
      <p><a href="${SITE_URL}/admin/moderation">Ver todos los reportes pendientes →</a></p>
    `,
  };
}

/** Un correo de seguridad infantil no salio: a Sentry, para atender el reporte a mano. */
function avisarUrgenteSinEnviar(record: ReportRecord, causa: string, detalle?: string): void {
  Sentry.captureMessage("[report-webhook] alerta de child_safety sin enviar: el email falló", {
    level: "fatal",
    tags: { source: "report-webhook", reason: "child_safety", email_failure: causa },
    contexts: {
      report: {
        id: record.id,
        target_type: record.target_type,
        target_id: record.target_id,
        created_at: record.created_at,
        admin_url: adminLink(record.id),
      },
      email: { detail: detalle },
    },
  });
}

export async function POST(request: Request): Promise<Response> {
  // 1. Que la mando la base
  const expectedSecret = process.env.SUPABASE_WEBHOOK_SECRET;
  const providedSecret = request.headers.get("x-webhook-secret");

  if (!expectedSecret) {
    console.error("[report-webhook] SUPABASE_WEBHOOK_SECRET no configurado");
    return NextResponse.json({ ok: false, error: "Webhook secret not configured" }, { status: 500 });
  }

  const noAutorizado = () => new NextResponse("Unauthorized", { status: 401 });
  const conSecreto = !!providedSecret && secretosIguales(expectedSecret, providedSecret);
  const firma = request.headers.get("x-webhook-signature");
  if (!conSecreto && (!firma || Number(request.headers.get("content-length") ?? "0") > LIMITE_FIRMADO_BYTES)) return noAutorizado();

  const cuerpo = await request.text();
  if (!conSecreto && Buffer.byteLength(cuerpo, "utf8") > LIMITE_FIRMADO_BYTES) return noAutorizado();
  if (firma && !firmaVigente(cuerpo, request.headers.get("x-webhook-timestamp"), firma, expectedSecret)) {
    if (!conSecreto) return noAutorizado();
    // El aviso no se pierde, pero mientras pase esto la base no puede dejar de mandar el secreto.
    Sentry.captureMessage("[report-webhook] la firma del aviso no cuadra; se aceptó por el secreto", {
      level: "warning",
      tags: { source: "report-webhook" },
    });
  }

  // 2. Parsear y validar payload
  let rawBody: unknown;
  try {
    rawBody = JSON.parse(cuerpo);
  } catch {
    return new NextResponse("Bad Request", { status: 400 });
  }

  const parsedEnvelope = webhookEnvelopeSchema.safeParse(rawBody);
  if (!parsedEnvelope.success) {
    return new NextResponse("Bad Request", { status: 400 });
  }

  const payload = parsedEnvelope.data;
  if (payload.type !== "INSERT" || payload.table !== "reports" || !payload.record) {
    return NextResponse.json({ ok: true, skipped: true }, { status: 200 });
  }

  const parsedRecord = reportRecordSchema.safeParse(payload.record);
  if (!parsedRecord.success) {
    return new NextResponse("Bad Request", { status: 400 });
  }

  const record: ReportRecord = parsedRecord.data;
  const urgente = record.reason === "child_safety";

  // 3. Freno, DESPUES del secreto.
  //
  // El orden importa: puesto antes, cualquiera podria agotarle la cuota al
  // webhook legitimo de Supabase sin conocer el secreto, que es una denegacion
  // de servicio sobre las notificaciones de moderacion — justo lo que no
  // conviene apagar.
  //
  // Los demas motivos, en una cubeta propia y holgada: el emisor legitimo es un solo origen y su
  // cadencia la marca cuantos reportes entran. Esto no es la defensa, es el
  // tope que impide que alguien con el secreto en la mano inunde la bandeja.
  //
  // Todos llegan desde la misma direccion, la de la base. Por eso los de
  // seguridad infantil se cuentan por lo reportado y por minuto: ni los demas
  // motivos ni muchos sobre una misma cosa le quitan el correo a otro.
  const cuotaWebhook = urgente
    ? await check(reportUrgenteRateLimit, `webhook-urgente:${record.target_type}:${record.target_id}`)
    : await check(reportIpRateLimit, `webhook:${getClientIp(request.headers)}`);
  if (!cuotaWebhook.success) {
    if (urgente) avisarUrgenteSinEnviar(record, "sin_cuota");
    return new NextResponse("Too Many Requests", {
      status: 429,
      headers: { "Retry-After": "60" },
    });
  }

  // 4. CSAM siempre dispara email URGENTE (no se incluye en burst dedup)
  if (urgente) {
    const urgentResult = await sendAdminEmail({
      ...renderUrgentEmail(record),
      urgent: true,
    });

    if (!urgentResult.sent) {
      // Seguimos respondiendo 200: el trigger trg_reports_child_safety ya dejó
      // la fila en critical_reports, y notify_report_created dispara con
      // net.http_post sin reintentos, así que un status de error no
      // reenviaría el correo — solo ensuciaría net._http_response. Lo que no
      // puede pasar es que el único canal de alerta muera en un console.error:
      // esto va a Sentry con el id del reporte para poder atenderlo a mano.
      avisarUrgenteSinEnviar(record, urgentResult.reason, urgentResult.detail);
    }

    return NextResponse.json(
      { ok: true, urgent: true, emailed: urgentResult.sent },
      { status: 200 }
    );
  }

  // 5. Burst dedup
  const now = Date.now();
  pruneRecent(now);

  if (recentEmails.length === DIGEST_THRESHOLD) {
    // Justo cruzamos el umbral: enviamos UN email "burst" y omitimos siguientes
    recentEmails.push(now);
    const burstResult = await sendAdminEmail(
      renderBurstEmail(record, DIGEST_THRESHOLD + 1)
    );
    return NextResponse.json(
      { ok: true, burst: true, emailed: burstResult.sent },
      { status: 200 }
    );
  }

  if (recentEmails.length > DIGEST_THRESHOLD) {
    // Ya en modo burst: omitir email, incrementar contador
    recentEmails.push(now);
    return NextResponse.json({ ok: true, suppressed: true }, { status: 200 });
  }

  // 6. Modo normal
  recentEmails.push(now);
  const normalResult = await sendAdminEmail(renderNormalEmail(record));
  return NextResponse.json(
    { ok: true, emailed: normalResult.sent },
    { status: 200 }
  );
}
