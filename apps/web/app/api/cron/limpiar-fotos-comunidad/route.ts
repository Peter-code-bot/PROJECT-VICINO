import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { COMMUNITY_BUCKET } from "@/lib/comunidades/media";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Lo que no quepa sale en las corridas siguientes: la base lo da de lo mas antiguo a lo mas nuevo. */
const POR_CORRIDA = 500;
/**
 * El freno: si sobra mas de una de cada tantas, lo mas probable es que la lista este mal, y lo que se
 * quita no vuelve. Con 25 archivos deja pasar 5; una publicacion que se quedo a medias deja 4 como
 * mucho. Si algun dia sobran de verdad mas, se revisa y se cambia aqui.
 */
const UNA_DE_CADA = 5;
const TAGS = { action: "cron_limpiar_fotos_comunidad" };

/**
 * Quita del almacen las fotos de comunidades que ya nadie usa: las que se
 * eligieron y no se publicaron, y las de lo que se elimino. Cuales son lo decide
 * la base (fotos_de_comunidad_sin_uso, 20261223235700), que deja fuera lo reciente
 * y lo que paso por la cola critica. Los archivos se quitan por la API del almacen:
 * borrar su fila dejaria el archivo.
 *
 * Vercel Cron la llama una vez al dia (apps/web/vercel.json), igual que a
 * wallet-sync. Si falla, la siguiente corrida vuelve a encontrar lo mismo. No
 * contesta ni anota ninguna ruta: llevan ids de personas.
 */
async function limpiar(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ ok: false, error: "CRON_SECRET not configured" }, { status: 500 });
  }
  const esperado = Buffer.from(`Bearer ${cronSecret}`);
  const recibido = Buffer.from(request.headers.get("authorization") ?? "");
  if (recibido.length !== esperado.length || !timingSafeEqual(recibido, esperado)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const supabase = createAdminClient();
  const { data, error } = await supabase.rpc("fotos_de_comunidad_sin_uso", { p_limite: POR_CORRIDA });
  if (error) {
    Sentry.captureException(error, { tags: TAGS });
    return NextResponse.json({ ok: false, error: "query_failed" }, { status: 500 });
  }
  const [primera] = data;
  if (!primera) return NextResponse.json({ ok: true, sinUso: 0, quitadas: 0 });

  const { sobran, total } = primera;
  // Negado a proposito: si faltara una de las dos cuentas, tampoco quita nada.
  if (!(sobran * UNA_DE_CADA <= total)) {
    Sentry.captureMessage("Comunidades: sobran demasiadas fotos y la limpieza no quito ninguna", { level: "error", tags: TAGS, extra: { sobran, total } });
    return NextResponse.json({ ok: false, error: "too_many", sobran, total }, { status: 500 });
  }

  const almacen = await supabase.storage.from(COMMUNITY_BUCKET).remove(data.map(({ ruta }) => ruta));
  if (almacen.error) {
    Sentry.captureException(almacen.error, { tags: TAGS });
    return NextResponse.json({ ok: false, error: "storage_failed" }, { status: 500 });
  }
  const cuentas = { sinUso: data.length, quitadas: almacen.data.length };
  if (cuentas.quitadas < cuentas.sinUso) {
    // Las que se quedan vuelven a salir primero manana: si son muchas, no dejan avanzar.
    Sentry.captureMessage("Comunidades: quedaron fotos sin uso en el almacen", { level: "warning", tags: TAGS, extra: cuentas });
  }
  return NextResponse.json({ ok: true, ...cuentas });
}

export const GET = limpiar;
export const POST = limpiar;
