import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { createAdminClient } from "@/lib/supabase/admin";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";
import { resumenIngestaSchema } from "@/lib/whatsapp/webhook-schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HORA_MS = 60 * 60 * 1000;
const DIA_MS = 24 * HORA_MS;
/**
 * Aunque Vercel se salte una corrida, la siguiente todavia avisa. La hora de mas
 * es porque cada corrida puede salir hasta 59 minutos tarde.
 */
const TOPE_DE_SILENCIO_MS = 3 * DIA_MS + HORA_MS;

/**
 * Lo ultimo que recibio es de hace uno a tres dias: se acaba de callar. Lo que
 * lleva mas tiempo asi ya se aviso, y lo que nunca ha recibido nada no se usa,
 * como el numero de prueba de Meta: ninguno de los dos avisa cada dia.
 */
function seAcabaDeCallar(ultimo: string | null | undefined, ahora: number): boolean {
  if (!ultimo) return false;
  const silencio = ahora - Date.parse(ultimo);
  return silencio > DIA_MS && silencio <= TOPE_DE_SILENCIO_MS;
}

/** Con su conversacion mas reciente; ninguna, si nunca le han escrito. */
interface Numero {
  conversaciones_whatsapp: { ultimo_entrante_at: string | null }[];
}
const loUltimo = (numero: Numero) => numero.conversaciones_whatsapp[0]?.ultimo_entrante_at;
/** Lo mas reciente que recibio alguno de estos; 0 si ninguno ha recibido nada. */
const loUltimoDe = (numeros: readonly Numero[]) => Math.max(0, ...numeros.map((numero) => Date.parse(loUltimo(numero) ?? "") || 0));

/**
 * Avisa en Sentry si Meta venia mandando mensajes de WhatsApp y lleva 24 horas
 * sin mandar nada. Cuando se cae el webhook no falla nada: la bandeja solo se
 * queda quieta, y sin esto no se entera nadie.
 *
 * Un numero que se calla mientras los demas reciben queda como advertencia,
 * porque puede ser un dia sin clientes. El que su tienda desconecto o quito no
 * cuenta: ya no recibe. Vercel Cron la llama una vez al dia
 * (apps/web/vercel.json), igual que a wallet-sync: el aviso llega uno o dos dias
 * despues de lo ultimo que se recibio, tres si Vercel se salta una corrida.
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

  const ahora = Date.now();
  const suConversacion = { referencedTable: "conversaciones_whatsapp" };
  const supabase = createAdminClient();
  const [canales, recibidos] = await Promise.all([
    // Cada numero con la conversacion donde le escribieron por ultima vez. Con la
    // llave nombrada, porque hay dos entre estas tablas; y con «*», porque
    // `conexion` llega con la migracion 20261228000000. Tambien los que estan en
    // pausa: siguen recibiendo, y lo ultimo que llego puede ser de uno.
    supabase
      .from("canales_whatsapp")
      .select("*, conversaciones_whatsapp!conversaciones_whatsapp_canal_id_fkey(ultimo_entrante_at)")
      .lt("created_at", new Date(ahora - DIA_MS).toISOString())
      .order("ultimo_entrante_at", { ...suConversacion, ascending: false, nullsFirst: false })
      .limit(1, suConversacion),
    // Lo ultimo que mando Meta, de cualquier numero: mensajes, entregados o leidos. Y que hizo la base con eso.
    supabase.from("eventos_webhook_whatsapp").select("recibido_at, resultado, cuerpo->phone_number_ids").order("recibido_at", { ascending: false }).limit(1),
  ]);
  if (canales.error || recibidos.error) {
    Sentry.captureException(canales.error ?? recibidos.error, { tags: { action: "cron_whatsapp_latido" } });
    return NextResponse.json({ ok: false, error: "query_failed" }, { status: 500 });
  }

  const conectados = canales.data.filter(({ conexion }) => conexion !== "desconectada");
  const desconectados = canales.data.filter(({ conexion }) => conexion === "desconectada");
  const activos = conectados.filter(({ estado }) => estado === "activo");
  const callados = activos.filter((canal) => seAcabaDeCallar(loUltimo(canal), ahora));
  const [aviso] = recibidos.data;
  const ultimo = aviso?.recibido_at;
  const traia = resumenIngestaSchema.safeParse(aviso?.resultado).data;
  // Si lo ultimo que llego era de uno que su tienda desconecto, que Meta calle no dice nada de los demas: se miran uno por uno.
  // Desde la migracion 20261231000600 eso ya no mueve su conversacion, y solo se sabe por lo que conto ese aviso.
  const eraDelDesconectado = loUltimoDe(desconectados) > loUltimoDe(activos) || Boolean(traia?.sin_canal || traia?.desconectados);
  // Igual si ninguno de sus numeros sigue conectado. Del que ya se quito no queda fila: lo dice su aviso, que se vacia pero los conserva
  // (20261231001100).
  const numeros = aviso?.phone_number_ids;
  const ningunoSigue = Array.isArray(numeros) && numeros.length > 0 && !conectados.some(({ phone_number_id }) => numeros.includes(phone_number_id));
  const sinAvisos = activos.length > 0 && !eraDelDesconectado && !ningunoSigue && seAcabaDeCallar(ultimo, ahora);
  if (sinAvisos) {
    // Con la hora de lo ultimo recibido, cada caida es otro problema. Sentry avisa
    // cuando se abre uno: en uno compartido, si nadie lo cerro, no diria nada.
    Sentry.captureMessage("WhatsApp: Meta lleva 24 horas sin mandar nada", {
      level: "error",
      fingerprint: ["cron_whatsapp_latido", String(ultimo)],
      tags: { action: "cron_whatsapp_latido" },
      extra: { ultimo },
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
  return NextResponse.json({ ok: true, activos: activos.length, callados: callados.length, sinAvisos });
}

export const GET = revisar;
export const POST = revisar;
