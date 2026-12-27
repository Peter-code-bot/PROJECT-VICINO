import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { BANDEJA_META_ACTIVA } from "@/lib/redes/bandera";
import { CONECTAR_REDES_ACTIVO } from "@/lib/redes/bandera-conectar";
import { revisarCuentas } from "@/lib/redes/revisar-cuentas";
import { revisarLasDelEquipo } from "@/lib/redes/revisar-las-del-equipo";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Revisa cada dia las cuentas de Instagram, Messenger y WhatsApp que conecto cada tienda
 * (lib/redes/revisar-cuentas.ts) y las de Instagram y Messenger que conecto el equipo
 * (lib/redes/revisar-las-del-equipo.ts). Vercel Cron la llama una vez al dia, a las 11:15 UTC
 * (apps/web/vercel.json), con el mismo `Authorization: Bearer ${CRON_SECRET}` que a las
 * demas; tambien se puede llamar a mano con POST. Contesta solo cuantas: nada de quien es
 * cada cuenta. Con 500 si no pudo leer las de las tiendas o si les falta algo configurado.
 *
 * Con «Conectar» apagado sigue corriendo, porque quien ya conecto algo lo sigue usando. Con las
 * dos bandejas apagadas tambien no consulta nada: las tablas pueden no existir todavia.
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
  if (!CONECTAR_REDES_ACTIVO && !BANDEJA_META_ACTIVA && !BANDEJA_WHATSAPP_ACTIVA) return NextResponse.json({ ok: true, omitido: "redes_apagadas" });

  // A la vez, y ninguna espera a que la otra salga bien. Esta nunca lanza.
  const lasDelEquipo = revisarLasDelEquipo();
  try {
    const [revision, delEquipo] = [await revisarCuentas(), await lasDelEquipo];
    return NextResponse.json(delEquipo ? { ...revision, delEquipo } : revision, { status: revision.ok ? 200 : 500 });
  } catch (error) {
    Sentry.captureException(error, { tags: { action: "cron_redes_revision", paso: "revisar" } });
    await lasDelEquipo;
    return NextResponse.json({ ok: false, error: "query_failed" }, { status: 500 });
  }
}

export const GET = revisar;
export const POST = revisar;
