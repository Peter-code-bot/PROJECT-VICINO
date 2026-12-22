/**
 * POST /api/reports — crear un reporte de contenido user-generated.
 *
 * Flujo:
 *   1. Verifica sesión autenticada.
 *   2. Rate limit: 10/hora por cuenta y 30/hora por IP, aplicado AQUÍ. El de
 *      la cuenta lo cuenta también la base al guardar (20261221220500).
 *      Antes esta línea decía "aplicado por middleware.ts" y era falso: en
 *      Next 16 el middleware es proxy.ts, y proxy.ts solo cubre
 *      /auth/callback-server. La ruta llevaba desde su primer día sin ningún
 *      límite, con el comentario asegurando que sí lo tenía.
 *   3. Valida payload con zod.
 *   4. Verifica que no es self-report (lookup en tabla del target).
 *   5. INSERT en public.reports con auth.uid() como reporter_id.
 *   6. La RLS users_can_create_reports valida que reporter_id = auth.uid().
 *   7. Trigger trg_reports_auto_hide auto-oculta el target a 3+ reports.
 *   8. Trigger trg_reports_child_safety: si es CSAM, oculta el CONTENIDO
 *      (anuncio, reseña o mensaje) al primer reporte y encola en
 *      critical_reports. No oculta perfiles enteros, y deja de auto-ocultar
 *      a partir del cuarto reporte de la misma cuenta en 24h — encolando
 *      igual, para que ninguna denuncia se pierda.
 *      Un evento de comunidad se oculta con las mismas dos reglas, en su
 *      propio trigger (trg_reports_oculta_evento).
 *   9. Database Webhook dispara el email al admin (si configurado).
 *
 * Errors:
 *   401 — sin autenticación
 *   400 — payload inválido
 *   403 — self-report
 *   409 — ya reportaste este contenido (UNIQUE constraint)
 *   429 — demasiados reportes, de la ruta o de la base (PT429)
 *   500 — otro error
 */

import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { enforce, getClientIp, reportRateLimit, reportIpRateLimit } from "@/lib/rate-limit";
import { createReportSchema, type ReportTargetType } from "@vicino/shared";

// El esquema vive en packages/shared (validators/moderation.ts) y es el MISMO
// que usa report-modal.tsx. Esta ruta tenia una copia local de los dos enums,
// y una copia es un espejo mas que el build no vigila: cuando la base gano
// 'community_post' la copia se quedo atras y el reporte moria aqui con 400
// antes de llegar a checkSelfReport.
const reportSchema = createReportSchema;

const DEMASIADOS_REPORTES = "Has enviado demasiados reportes. Espera un momento e intenta de nuevo.";

export async function POST(request: Request): Promise<Response> {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json(
      { error: "Debes iniciar sesión para reportar contenido." },
      { status: 401 }
    );
  }

  // El limite de peticiones, que hasta hoy solo existia en el docstring de
  // arriba. Decia "aplicado por middleware.ts (10/hora/IP)" y no habia tal:
  // middleware.ts no existe en Next 16 (es proxy.ts) y proxy.ts solo protege
  // /auth/callback-server. Se aplica aqui, en la propia ruta, que es donde no
  // se puede perder de vista.
  //
  // Va DESPUES de comprobar la sesion a proposito: sin sesion se sale con 401
  // sin gastar cuota, asi que nadie puede agotarle el cupo a otro.
  const ip = getClientIp(request.headers);
  const porCuenta = await enforce(reportRateLimit, `report:${user.id}`);
  const porIp = await enforce(reportIpRateLimit, `report-ip:${ip}`);
  if (!porCuenta.ok || !porIp.ok) {
    return NextResponse.json({ error: DEMASIADOS_REPORTES }, { status: 429 });
  }

  // Parse + validate
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Payload inválido." },
      { status: 400 }
    );
  }

  const parsed = reportSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Datos inválidos.", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { target_type, target_id, reason, description } = parsed.data;

  // Self-report check
  const isSelfReport = await checkSelfReport(supabase, user.id, target_type, target_id);
  if (isSelfReport === "self") {
    return NextResponse.json(
      { error: "No puedes reportar tu propio contenido." },
      { status: 403 }
    );
  }
  if (isSelfReport === "not_found") {
    return NextResponse.json(
      { error: "El contenido reportado no existe o fue eliminado." },
      { status: 404 }
    );
  }

  // Insert
  const { data, error } = await supabase
    .from("reports")
    .insert({
      reporter_id: user.id,
      target_type,
      target_id,
      reason,
      description: description ?? null,
    })
    .select("id")
    .single();

  if (error) {
    // UNIQUE constraint → ya reportó este contenido
    if (error.code === "23505") {
      return NextResponse.json(
        { error: "Ya reportaste este contenido. Lo revisaremos pronto." },
        { status: 409 }
      );
    }
    // El tope por cuenta, contado en la base
    if (error.code === "PT429") {
      return NextResponse.json({ error: DEMASIADOS_REPORTES }, { status: 429 });
    }
    // FK violation u otros
    console.error("[/api/reports] insert error", { code: error.code, message: error.message });
    return NextResponse.json(
      { error: "No pudimos guardar tu reporte. Intenta de nuevo." },
      { status: 500 }
    );
  }

  return NextResponse.json({ ok: true, id: data.id }, { status: 201 });
}

type SelfReportCheck = "ok" | "self" | "not_found";

async function checkSelfReport(
  supabase: Awaited<ReturnType<typeof createClient>>,
  reporterId: string,
  targetType: ReportTargetType,
  targetId: string
): Promise<SelfReportCheck> {
  if (targetType === "user") {
    if (targetId === reporterId) return "self";
    // Esta rama devolvia "ok" sin mirar nada. Como reports.target_id es
    // polimorfica y por eso no tiene clave foranea, un uuid inventado entraba
    // como fila valida -- y cada fila dispara notify_report_created, que manda
    // un correo URGENTE por Resend. O sea: basura en la tabla y una bandeja de
    // entrada llena, con solo mandar uuids al azar.
    //
    // Las otras tres ramas (listing, review, message) si comprueban existencia
    // porque necesitan el dueno para detectar el autorreporte. Esta no lo
    // necesitaba y por eso se quedo sin comprobar; el efecto colateral era que
    // tampoco comprobaba que la persona existiera.
    const { data, error } = await supabase
      .from("profiles")
      .select("id")
      .eq("id", targetId)
      .maybeSingle();
    if (error) return "ok"; // la lookup fallo: no se castiga al que reporta
    if (!data) return "not_found";
    return "ok";
  }

  if (targetType === "listing") {
    const { data, error } = await supabase
      .from("products_services")
      .select("creador_id")
      .eq("id", targetId)
      .maybeSingle();
    if (error) return "ok"; // si la lookup falla, dejamos pasar; DB tiene defensa
    if (!data) return "not_found";
    return data.creador_id === reporterId ? "self" : "ok";
  }

  if (targetType === "review") {
    const { data, error } = await supabase
      .from("reviews")
      .select("reviewer_id")
      .eq("id", targetId)
      .maybeSingle();
    if (error) return "ok";
    if (!data) return "not_found";
    return data.reviewer_id === reporterId ? "self" : "ok";
  }

  if (targetType === "message") {
    const { data, error } = await supabase
      .from("messages")
      .select("autor_id")
      .eq("id", targetId)
      .maybeSingle();
    if (error) return "ok";
    if (!data) return "not_found";
    return data.autor_id === reporterId ? "self" : "ok";
  }

  // Publicacion o comentario del muro de una comunidad. Sin esta rama el tipo
  // caia en el "ok" final y cualquier uuid inventado entraba como reporte
  // valido (con su correo URGENTE por Resend). La lookup va con la sesion de
  // quien reporta, asi que la policy del muro decide que existe: una
  // publicacion de una comunidad privada ajena, o ya oculta, no se puede
  // reportar porque no se puede ver -- que es lo correcto, no hay nada que
  // denunciar de lo que no se ha visto.
  if (targetType === "community_post") {
    const { data, error } = await supabase
      .from("community_posts")
      .select("author_id")
      .eq("id", targetId)
      .maybeSingle();
    if (error) return "ok";
    if (!data) return "not_found";
    return data.author_id === reporterId ? "self" : "ok";
  }

  // Un evento se lee con detalle_evento, como en su pagina: la tabla no tiene
  // lectura directa. Con la sesion de quien reporta, sin fila es que no lo ve
  // o ya no existe. No dice quien lo creo, asi que no hay "self": a quien
  // dirige la comunidad la pagina no le ofrece reportar su propio evento.
  if (targetType === "community_event") {
    const { data, error } = await supabase.rpc("detalle_evento", { p_event_id: targetId });
    if (error) return "ok";
    return data && data.length > 0 ? "ok" : "not_found";
  }

  return "ok";
}
