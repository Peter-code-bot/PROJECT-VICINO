"use server";

/**
 * Contestar y marcar leida una conversacion de Instagram o Messenger. El recorrido es
 * el de WhatsApp (../whatsapp/actions.ts): preparar en la base, mandar por Meta y
 * cerrar en la base. Dos diferencias: antes de mandar se pide el token de la pagina, y
 * lo que se queda «sin confirmar» se cierra solo si Meta manda su eco.
 *
 * En una cuenta que conecto el vendedor se contesta con su llave. Se pide lo primero: sin
 * ella no se prepara nada. Su Instagram no tiene pagina: con esa misma llave se manda.
 */
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import * as Sentry from "@sentry/nextjs";
import { z } from "zod";

import { enforce, metaEnvioRateLimit, readHeavyRateLimit } from "@/lib/rate-limit";
import { BANDEJA_META_ACTIVA } from "@/lib/redes/bandera";
import { esDeLaLlave, motivoDeMeta, type MotivoDeMeta } from "@/lib/redes/clasificar";
import { configuracionMeta } from "@/lib/redes/config";
import {
  clienteDeCuenta,
  enviarTextoDeRed,
  marcarVistoEnRed,
  type DestinoDeRed,
  type ResultadoEnvioDeRed,
} from "@/lib/redes/graph";
import { llaveDeCanal, type LlaveDeCanal } from "@/lib/redes/llave-de-canal";
import { LARGO_DE_RED, NOMBRE_DE_RED, mensajeParaUsuarioDeRed, redDe, yaNoEstaConectada } from "@/lib/redes/presentacion";
import { createClient } from "@/lib/supabase/server";
import {
  CODIGO_CUENTA_PERSONAL,
  CODIGO_HAY_QUE_RECONECTAR,
  CODIGO_LLAVE_EN_DUDA,
  CODIGO_MENSAJES_APAGADOS,
  CODIGO_SIN_CONFIGURAR,
  MENSAJE_DEMASIADO_LARGO,
} from "@/lib/whatsapp/presentacion";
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
const SIN_AVISO = new Set<MotivoDeMeta>(["ventana", "persona", "ritmo"]);
/**
 * Rechazos que son de la cuenta y no de ese mensaje, y como se anotan: los arregla la tienda, y «Mis
 * redes» le dice como. A una cuenta personal no le sirve su llave ni al volverla profesional.
 */
const DE_LA_CUENTA = new Map<number | null, "mensajes_apagados" | "reconectar">([
  [CODIGO_MENSAJES_APAGADOS, "mensajes_apagados"],
  [CODIGO_CUENTA_PERSONAL, "reconectar"],
]);
const MENSAJE_GENERICO = "No se pudo enviar el mensaje. Intenta de nuevo en un momento.";
const TAGS = { action: "responderRedes" } as const;
/** Lo que se espera a Meta en lo que no es mandar el mensaje. */
const ESPERA_CORTA_MS = 5_000;

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** Con `cliente` null, la cuenta es del equipo y se contesta con el token de VICINO. */
type ConQueContestar = Extract<LlaveDeCanal, { ok: true }> & { cuenta: { plataforma: string; pagina_id: string } };

/**
 * La cuenta sale de la conversacion, leida con la sesion: si es de otra tienda no se encuentra.
 * Con todas sus columnas, porque `origen` y `conexion` no estan en la base de antes de 20261228000000.
 */
async function conQueContestar(
  supabase: Supabase,
  conversacionId: string,
  tienda: string,
): Promise<ConQueContestar | { ok: false; error: string }> {
  const { data, error } = await supabase.from("conversaciones_meta").select("canales_meta(*)").eq("id", conversacionId).maybeSingle();
  if (error) {
    Sentry.captureException(error, { tags: { action: "conQueContestar" } });
    return { ok: false, error: MENSAJE_GENERICO };
  }
  const cuenta = data?.canales_meta;
  if (!cuenta) return { ok: false, error: "No se encontró la conversación." };
  const red = redDe(cuenta.plataforma);
  if (cuenta.conexion === "desconectada") return { ok: false, error: yaNoEstaConectada(red) };
  const llave = await llaveDeCanal(cuenta, red, tienda);
  if (llave.ok) return { ...llave, cuenta };
  return { ok: false, error: llave.codigo === null ? MENSAJE_GENERICO : mensajeParaUsuarioDeRed(red, llave.codigo) };
}

async function comoPagina({ red, paginaId }: DestinoDeRed, { cuenta, cliente }: ConQueContestar): ReturnType<typeof clienteDeCuenta> {
  // La llave es de la cuenta por la que se pregunto. Si mientras tanto ya es otra, con esa no se le habla.
  if (cliente && (cuenta.plataforma !== red || cuenta.pagina_id !== paginaId)) {
    return { ok: false, codigo: CODIGO_LLAVE_EN_DUDA, detalle: "La cuenta cambio despues de pedir su llave" };
  }
  const config = cliente ?? configuracionMeta();
  if (!config) return { ok: false, codigo: CODIGO_SIN_CONFIGURAR, detalle: "Servidor sin META_ACCESS_TOKEN ni WHATSAPP_ACCESS_TOKEN" };
  return clienteDeCuenta({ ...config, timeoutMs: ESPERA_CORTA_MS }, { red, paginaId });
}

/** Sin el token de la pagina no salio nada: es un fallo que se puede repetir, nunca una duda. */
async function enviar(destino: DestinoDeRed, texto: string, con: ConQueContestar): Promise<ResultadoEnvioDeRed> {
  const pagina = await comoPagina(destino, con);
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

  const con = await conQueContestar(supabase, conversacionId, user.id);
  if (!con.ok) return con;

  const { data, error } = await supabase.rpc("preparar_envio_meta", { p_conversacion_id: conversacionId, p_texto: parsed.data.texto });
  if (error) {
    if (error.code === "42501") return { ok: false, error: "Necesitas iniciar sesión." };
    if (CON_MENSAJE_PROPIO.has(error.code)) return { ok: false, error: error.message };
    Sentry.captureException(error, { tags: { ...TAGS, paso: "preparar" } });
    return { ok: false, error: MENSAJE_GENERICO };
  }
  const destino = destinoSchema.parse(data);
  const { mensaje_id: mensajeId, texto } = preparadoSchema.parse(data);

  const envio = await enviar(destino, texto, con);
  if (envio.ok) {
    await cerrar(supabase, { p_mensaje_id: mensajeId, p_mid: envio.mid });
  } else {
    const codigo = String(envio.codigo ?? "sin-codigo");
    const contexto = { level: "warning", tags: { ...TAGS, red: destino.red, codigo }, extra: { mensajeId, detalle: envio.detalle } } as const;
    if (envio.sinConfirmar) {
      Sentry.captureMessage("Instagram y Messenger: envio sin confirmar", { ...contexto, fingerprint: ["redes_envio_sin_confirmar", codigo] });
    } else {
      await cerrar(supabase, { p_mensaje_id: mensajeId, p_error_codigo: envio.codigo ?? undefined, p_error_detalle: envio.detalle });
      const deLaCuenta = DE_LA_CUENTA.get(envio.codigo);
      if (deLaCuenta && con.cliente) await con.anotar(deLaCuenta);
      // Volver a conectar tambien le toca al vendedor, que ya lo leyo.
      const sinAviso = deLaCuenta !== undefined || envio.codigo === CODIGO_HAY_QUE_RECONECTAR || SIN_AVISO.has(motivoDeMeta(envio.codigo));
      if (!sinAviso) Sentry.captureMessage(`${NOMBRE_DE_RED[destino.red]} rechazo un envio (${codigo})`, contexto);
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
  const { conversacionId } = parsed.data;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false };
  const freno = await enforce(readHeavyRateLimit, `redes-leida:${user.id}`);
  if (!freno.ok) return { ok: false };

  const { data, error } = await supabase.rpc("marcar_leida_conversacion_meta", { p_conversacion_id: conversacionId });
  if (error) {
    if (error.code !== "42501") Sentry.captureException(error, { tags: { action: "marcarLeidaRedes" } });
    return { ok: false };
  }
  revalidatePath("/chat");
  // NULL: no habia nada por leer, o la cuenta esta suspendida. El «visto» sale despues
  // de contestar: mientras una accion corre, Next hace esperar a la siguiente, que puede
  // ser una respuesta.
  const destino = destinoSchema.safeParse(data);
  if (destino.success) {
    after(async () => {
      const con = await conQueContestar(supabase, conversacionId, user.id);
      if (con.ok) await avisarVisto(destino.data, con);
    });
  }
  return { ok: true };
}

/** Mejor esfuerzo: solo se avisa si es de la llave o de un permiso, que tampoco dejaria contestar. */
async function avisarVisto(destino: DestinoDeRed, con: ConQueContestar): Promise<void> {
  const pagina = await comoPagina(destino, con);
  const visto = pagina.ok ? await marcarVistoEnRed(pagina.cliente, destino) : pagina;
  if (visto.ok || !esDeLaLlave(visto.codigo)) return;
  Sentry.captureMessage(`${NOMBRE_DE_RED[destino.red]} rechazo la confirmacion de lectura (${visto.codigo})`, {
    level: "warning",
    tags: { action: "marcarLeidaRedes", codigo: String(visto.codigo) },
    extra: { detalle: visto.detalle },
  });
}
