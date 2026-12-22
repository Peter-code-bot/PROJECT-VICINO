/**
 * Los avisos de Instagram y Messenger. Funciona como el de WhatsApp
 * (../whatsapp/route.ts, que explica por que la firma se comprueba dos veces y sobre
 * el cuerpo crudo), con una sola direccion para las dos redes.
 *
 * Lo propio de aqui: Meta quiere el 200 en 5 segundos y, tras una hora de fallos, da
 * de baja la pagina. Por eso un mensaje que la base no puede guardar se contesta con
 * 200 y se avisa a Sentry, y solo se pide el reintento cuando la base se cae.
 */
import { NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { z } from "zod";

import { cubetaPorIp } from "@/lib/cubeta-ip";
import { check, getClientIp, webhookMetaRateLimit } from "@/lib/rate-limit";
import { BANDEJA_META_ACTIVA } from "@/lib/redes/bandera";
import { secretoAppMeta, tokenVerificacionMeta } from "@/lib/redes/config";
import { createClientSinSesion } from "@/lib/supabase/sin-sesion";
import { firmaWebhookValida, igualesEnTiempoConstante } from "@/lib/whatsapp/firma";
import { LIMITE_CUERPO_WEBHOOK_BYTES } from "@/lib/whatsapp/presentacion";
import { cuerpoWebhookMetaSchema } from "@/lib/whatsapp/webhook-schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const OBJETOS = new Set(["page", "instagram"]);
const RE_RETO = /^[A-Za-z0-9_-]{1,128}$/;
const SIN_CACHE = { "Cache-Control": "no-store" };

const cuantos = z.number().int().nonnegative();
const resumenSchema = z.looseObject({
  duplicado: z.boolean(),
  nuevos: cuantos,
  sin_canal: cuantos,
  en_espera: cuantos,
  fallidos: cuantos,
  /** SQLSTATE del ultimo evento que no se pudo guardar. */
  codigo: z.string().optional(),
});

const json = (cuerpo: Record<string, unknown>, status: number) => NextResponse.json(cuerpo, { status, headers: SIN_CACHE });
const texto = (cuerpo: string, status: number) =>
  new Response(cuerpo, { status, headers: { ...SIN_CACHE, "Content-Type": "text/plain; charset=utf-8" } });

function avisar(mensaje: string, codigo?: string, level: "error" | "warning" = "error") {
  Sentry.captureMessage(`Webhook de Instagram y Messenger: ${mensaje}`, {
    level,
    tags: { route: "webhooks/meta", ...(codigo ? { codigo } : {}) },
  });
}

/** Como se contesta cada rechazo del RPC. Los demas son una caida: 500, y Meta reintenta. */
const RECHAZOS: Record<string, { status: number; error: string; aviso: string }> = {
  P0401: { status: 401, error: "Firma invalida", aviso: "la firma paso en Vercel pero no en el Vault (secretos distintos)" },
  "22023": { status: 400, error: "Cuerpo invalido", aviso: "la base rechazo un cuerpo que la ruta ya habia validado" },
  "55000": { status: 503, error: "Webhook sin configurar", aviso: "falta el secreto de la app en el Vault" },
};

export async function GET(request: Request) {
  if (!BANDEJA_META_ACTIVA) return texto("Not Found", 404);
  const esperado = tokenVerificacionMeta();
  if (!esperado) return texto("Webhook sin configurar", 503);

  const parametros = new URL(request.url).searchParams;
  const token = parametros.get("hub.verify_token");
  const reto = parametros.get("hub.challenge");
  if (parametros.get("hub.mode") !== "subscribe" || !token || !reto || !RE_RETO.test(reto) || !igualesEnTiempoConstante(token, esperado))
    return texto("Forbidden", 403);
  return texto(reto, 200);
}

export async function POST(request: Request) {
  if (!BANDEJA_META_ACTIVA) return json({ error: "No encontrado" }, 404);
  const freno = await check(webhookMetaRateLimit, cubetaPorIp("meta-webhook", getClientIp(request.headers)));
  if (!freno.success) return json({ error: "Demasiadas solicitudes" }, 429);

  const firma = request.headers.get("x-hub-signature-256");
  if (!firma) return json({ error: "Falta la firma" }, 401);
  const secreto = secretoAppMeta();
  if (!secreto) {
    avisar("falta el App Secret en el servidor (META_APP_SECRET o WHATSAPP_APP_SECRET)");
    return json({ error: "Webhook sin configurar" }, 503);
  }

  if (Number(request.headers.get("content-length") ?? "0") > LIMITE_CUERPO_WEBHOOK_BYTES) return json({ error: "Cuerpo demasiado grande" }, 413);
  const cuerpo = await request.text();
  if (Buffer.byteLength(cuerpo, "utf8") > LIMITE_CUERPO_WEBHOOK_BYTES) return json({ error: "Cuerpo demasiado grande" }, 413);
  if (!firmaWebhookValida(cuerpo, firma, secreto)) return json({ error: "Firma invalida" }, 401);

  let parseado: unknown;
  try {
    parseado = JSON.parse(cuerpo);
  } catch {
    return json({ error: "JSON invalido" }, 400);
  }
  const forma = cuerpoWebhookMetaSchema.safeParse(parseado);
  if (!forma.success) return json({ error: "Forma invalida" }, 400);
  if (!OBJETOS.has(forma.data.object)) {
    // Viene firmado por Meta: alguien pego aqui la direccion de otro producto, y Meta lo da por entregado.
    avisar(`llego un aviso de otro producto de Meta (${forma.data.object.slice(0, 40)})`, undefined, "warning");
    return json({ ok: true, ignorado: true }, 200);
  }

  const { data, error } = await createClientSinSesion().rpc("ingerir_webhook_meta", { p_firma: firma, p_cuerpo: cuerpo });
  if (error) {
    const rechazo = RECHAZOS[error.code];
    if (rechazo) {
      avisar(rechazo.aviso, error.code);
      return json({ error: rechazo.error }, rechazo.status);
    }
    Sentry.captureException(error, { tags: { route: "webhooks/meta", codigo: error.code ?? "sin-codigo" } });
    return json({ error: "Error interno" }, 500);
  }

  const resumen = resumenSchema.safeParse(data);
  if (!resumen.success) {
    avisar("la base devolvio un resumen con otra forma", undefined, "warning");
    return json({ ok: true }, 200);
  }
  if (resumen.data.fallidos > 0) avisar("un mensaje no se pudo guardar", resumen.data.codigo);
  if (resumen.data.en_espera > 0) avisar("otra app conectada a la cuenta esta atendiendo sus conversaciones", undefined, "warning");
  return json({ ok: true, ...resumen.data }, 200);
}
