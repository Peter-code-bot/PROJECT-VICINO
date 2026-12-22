"use server";

/**
 * Contestar y marcar leida una conversacion de Instagram o Messenger. El recorrido es
 * el de WhatsApp (../whatsapp/actions.ts): preparar en la base, mandar por Meta y
 * cerrar en la base. Dos diferencias: antes de mandar se pide el token de la pagina, y
 * lo que se queda «sin confirmar» se cierra solo si Meta manda su eco.
 */
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import * as Sentry from "@sentry/nextjs";
import { z } from "zod";

import { enforce, metaEnvioRateLimit, readHeavyRateLimit } from "@/lib/rate-limit";
import { BANDEJA_META_ACTIVA } from "@/lib/redes/bandera";
import { configuracionMeta } from "@/lib/redes/config";
import {
  clienteDePagina,
  enviarTextoDeRed,
  marcarVistoEnRed,
  type DestinoDeRed,
  type ResultadoEnvioDeRed,
} from "@/lib/redes/graph";
import { LARGO_DE_RED, NOMBRE_DE_RED, mensajeParaUsuarioDeRed, motivoDeMeta } from "@/lib/redes/presentacion";
import { createClient } from "@/lib/supabase/server";
import { CODIGO_SIN_CONFIGURAR, MENSAJE_DEMASIADO_LARGO } from "@/lib/whatsapp/presentacion";
import type { ResultadoResponder } from "../whatsapp/actions";

const conversacionSchema = z.strictObject({ conversacionId: z.uuid() });

const responderSchema = conversacionSchema.extend({
  // El tope de cada red lo aplica la base; este es el mayor de los dos.
  texto: z.string().trim().min(1, "Escribe un mensaje.").max(LARGO_DE_RED.messenger.maximo, MENSAJE_DEMASIADO_LARGO),
});

const destinoSchema = z
  .looseObject({ plataforma: z.enum(["instagram", "messenger"]), pagina_id: z.string(), contacto_id: z.string() })
  .transform(({ plataforma, pagina_id, contacto_id }): DestinoDeRed => ({ red: plataforma, paginaId: pagina_id, contactoId: contacto_id }));
const preparadoSchema = z.looseObject({ mensaje_id: z.uuid(), texto: z.string() });

/** Errores que preparar_envio_meta escribe para la persona. */
const CON_MENSAJE_PROPIO = new Set(["22023", "55000", "P0002"]);
/** Del dia a dia: no hay nada que arreglar. */
const SIN_AVISO = new Set(["ventana", "persona", "ritmo"]);
const TAGS = { action: "responderRedes" } as const;
/** Lo que se espera a Meta en lo que no es mandar el mensaje. */
const ESPERA_CORTA_MS = 5_000;

type Supabase = Awaited<ReturnType<typeof createClient>>;

async function comoPagina(paginaId: string): ReturnType<typeof clienteDePagina> {
  const config = configuracionMeta();
  if (!config) return { ok: false, codigo: CODIGO_SIN_CONFIGURAR, detalle: "Servidor sin META_ACCESS_TOKEN ni WHATSAPP_ACCESS_TOKEN" };
  return clienteDePagina({ ...config, timeoutMs: ESPERA_CORTA_MS }, paginaId);
}

/** Sin el token de la pagina no salio nada: es un fallo que se puede repetir, nunca una duda. */
async function enviar(destino: DestinoDeRed, texto: string): Promise<ResultadoEnvioDeRed> {
  const pagina = await comoPagina(destino.paginaId);
  if (!pagina.ok) return { ...pagina, mensajeUsuario: mensajeParaUsuarioDeRed(destino.red, pagina.codigo), sinConfirmar: false };
  return enviarTextoDeRed({ ...pagina.cliente, timeoutMs: undefined }, { ...destino, texto });
}

/** Si la base falla se intenta otra vez: sin cerrar, el mensaje se queda «sin confirmar». */
async function cerrar(
  supabase: Supabase,
  args: { p_mensaje_id: string; p_mid?: string; p_error_codigo?: number; p_error_detalle?: string },
): Promise<void> {
  const primero = await supabase.rpc("cerrar_envio_meta", args);
  const { error } = primero.error ? await supabase.rpc("cerrar_envio_meta", args) : primero;
  if (error) Sentry.captureException(error, { tags: { ...TAGS, paso: "cerrar" } });
}

export async function responderRedes(input: unknown): Promise<ResultadoResponder> {
  if (!BANDEJA_META_ACTIVA) return { ok: false, error: "La bandeja de Instagram y Messenger no está disponible." };
  const parsed = responderSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Datos inválidos." };
  const { conversacionId } = parsed.data;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Necesitas iniciar sesión." };
  const freno = await enforce(metaEnvioRateLimit, `redes-envio:${user.id}`);
  if (!freno.ok) return { ok: false, error: freno.error };

  const { data, error } = await supabase.rpc("preparar_envio_meta", { p_conversacion_id: conversacionId, p_texto: parsed.data.texto });
  if (error) {
    if (error.code === "42501") return { ok: false, error: "Necesitas iniciar sesión." };
    if (CON_MENSAJE_PROPIO.has(error.code)) return { ok: false, error: error.message };
    Sentry.captureException(error, { tags: { ...TAGS, paso: "preparar" } });
    return { ok: false, error: "No se pudo enviar el mensaje. Intenta de nuevo en un momento." };
  }
  const destino = destinoSchema.parse(data);
  const { mensaje_id: mensajeId, texto } = preparadoSchema.parse(data);

  const envio = await enviar(destino, texto);
  if (envio.ok) {
    await cerrar(supabase, { p_mensaje_id: mensajeId, p_mid: envio.mid });
  } else {
    const codigo = String(envio.codigo ?? "sin-codigo");
    const contexto = { level: "warning", tags: { ...TAGS, red: destino.red, codigo }, extra: { mensajeId, detalle: envio.detalle } } as const;
    if (envio.sinConfirmar) {
      Sentry.captureMessage("Instagram y Messenger: envio sin confirmar", { ...contexto, fingerprint: ["redes_envio_sin_confirmar", codigo] });
    } else {
      await cerrar(supabase, { p_mensaje_id: mensajeId, p_error_codigo: envio.codigo ?? undefined, p_error_detalle: envio.detalle });
      if (!SIN_AVISO.has(motivoDeMeta(envio.codigo))) Sentry.captureMessage(`${NOMBRE_DE_RED[destino.red]} rechazo un envio (${codigo})`, contexto);
    }
  }

  revalidatePath("/chat");
  revalidatePath(`/chat/redes/${conversacionId}`);
  return envio.ok ? { ok: true, mensajeId } : { ok: false, error: envio.mensajeUsuario };
}

export async function marcarLeidaRedes(input: unknown): Promise<{ ok: boolean }> {
  if (!BANDEJA_META_ACTIVA) return { ok: false };
  const parsed = conversacionSchema.safeParse(input);
  if (!parsed.success) return { ok: false };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false };
  const freno = await enforce(readHeavyRateLimit, `redes-leida:${user.id}`);
  if (!freno.ok) return { ok: false };

  const { data, error } = await supabase.rpc("marcar_leida_conversacion_meta", { p_conversacion_id: parsed.data.conversacionId });
  if (error) {
    if (error.code !== "42501") Sentry.captureException(error, { tags: { action: "marcarLeidaRedes" } });
    return { ok: false };
  }
  revalidatePath("/chat");
  // NULL: no habia nada por leer, o la cuenta esta suspendida. El «visto» sale despues
  // de contestar: mientras una accion corre, Next hace esperar a la siguiente, que puede
  // ser una respuesta.
  const destino = destinoSchema.safeParse(data);
  if (destino.success) after(() => avisarVisto(destino.data));
  return { ok: true };
}

/** Mejor esfuerzo: solo se avisa si falta un permiso, que tampoco dejaria contestar. */
async function avisarVisto(destino: DestinoDeRed): Promise<void> {
  const pagina = await comoPagina(destino.paginaId);
  const visto = pagina.ok ? await marcarVistoEnRed(pagina.cliente, destino) : pagina;
  if (visto.ok || motivoDeMeta(visto.codigo) !== "permiso") return;
  Sentry.captureMessage(`${NOMBRE_DE_RED[destino.red]} rechazo la confirmacion de lectura (${visto.codigo})`, {
    level: "warning",
    tags: { action: "marcarLeidaRedes", codigo: String(visto.codigo) },
    extra: { detalle: visto.detalle },
  });
}
