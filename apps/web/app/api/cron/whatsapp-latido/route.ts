import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { createAdminClient } from "@/lib/supabase/admin";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DIA_MS = 24 * 60 * 60 * 1000;

/**
 * Avisa en Sentry si hay numeros de WhatsApp activos y Meta lleva 24 horas sin
 * mandar nada. Cuando se cae el webhook no falla nada: la bandeja solo se queda
 * quieta, y sin esto no se entera nadie.
 *
 * Un numero callado mientras los demas reciben queda como advertencia, porque
 * puede ser un dia sin clientes. Vercel Cron la llama una vez al dia
 * (apps/web/vercel.json), igual que a wallet-sync: el aviso llega entre 24 y 48
 * horas despues de lo ultimo que se recibio.
 */
async function revisar(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ ok: false, error: "CRON_SECRET not configured" }, { status: 500 });
  }
  const esperado = Buffer.from(`Bearer ${cronSecret}`);
  const recibido = Buffer.from(request.headers.get("authorization") ?? "");
  if (recibido.length !== esperado.length || !timingSafeEqual(recibido, esperado)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  if (!BANDEJA_WHATSAPP_ACTIVA) return NextResponse.json({ ok: true, omitido: "bandeja_apagada" });

  const corte = Date.now() - DIA_MS;
  const hace24Horas = new Date(corte).toISOString();
  const supabase = createAdminClient();
  const [canales, recibidos] = await Promise.all([
    // Cada numero con una conversacion de las ultimas 24 horas: sin ninguna, esta
    // callado. Con la llave nombrada, porque hay dos entre estas tablas.
    supabase
      .from("canales_whatsapp")
      .select("id, conversaciones_whatsapp!conversaciones_whatsapp_canal_id_fkey(id)")
      .eq("estado", "activo")
      .lt("created_at", hace24Horas)
      .gte("conversaciones_whatsapp.ultimo_entrante_at", hace24Horas)
      .limit(1, { referencedTable: "conversaciones_whatsapp" }),
    // Lo ultimo que mando Meta, de cualquier numero: mensajes, entregados o leidos.
    supabase.from("eventos_webhook_whatsapp").select("recibido_at").order("recibido_at", { ascending: false }).limit(1),
  ]);
  if (canales.error || recibidos.error) {
    Sentry.captureException(canales.error ?? recibidos.error, { tags: { action: "cron_whatsapp_latido" } });
    return NextResponse.json({ ok: false, error: "query_failed" }, { status: 500 });
  }

  const callados = canales.data.filter((c) => c.conversaciones_whatsapp.length === 0);
  const ultimo = recibidos.data[0]?.recibido_at;
  const sinAvisos = canales.data.length > 0 && !(ultimo && Date.parse(ultimo) >= corte);
  if (sinAvisos) {
    // Con la hora de lo ultimo recibido, cada caida es otro problema. Sentry avisa
    // cuando se abre uno: en uno compartido, si nadie lo cerro, no diria nada.
    Sentry.captureMessage("WhatsApp: Meta lleva 24 horas sin mandar nada", {
      level: "error",
      fingerprint: ["cron_whatsapp_latido", ultimo ?? "nada"],
      tags: { action: "cron_whatsapp_latido" },
      extra: { ultimo: ultimo ?? null },
    });
  } else {
    for (const { id } of callados) {
      Sentry.captureMessage("WhatsApp: un numero activo lleva 24 horas sin recibir mensajes", {
        level: "warning",
        fingerprint: ["cron_whatsapp_latido", id],
        tags: { action: "cron_whatsapp_latido" },
        extra: { canal: id },
      });
    }
  }
  return NextResponse.json({ ok: true, activos: canales.data.length, callados: callados.length, sinAvisos });
}

export const GET = revisar;
export const POST = revisar;
