"use server";

/**
 * Server Actions de la bandeja de WhatsApp del vendedor.
 *
 * responderWhatsApp: preparar (RPC, valida dueno/ventana/largo y deja el
 * mensaje 'pendiente') -> enviar por la API de Meta -> cerrar (RPC, 'enviado'
 * con su wamid o 'fallido' con el error). El token de Meta solo vive en el
 * servidor (lib/whatsapp/config.ts); el cliente nunca lo ve ni habla con Meta.
 *
 * En una cuenta que conecto el vendedor se contesta con su llave
 * (lib/redes/llave-de-canal.ts). Se pide lo primero: sin ella no se prepara nada.
 *
 * Un envio que NO se pudo confirmar (sin respuesta, tiempo agotado, 2xx sin
 * identificador, 5xx por una falla de Meta) se deja 'pendiente' a proposito: Meta
 * pudo haberlo mandado y cerrarlo como 'fallido' invitaria a reenviar un mensaje
 * que ya llego. Si salio, el webhook lo confirma: Meta repite en cada estado el id
 * del mensaje, que va con el envio.
 *
 * marcarLeidaWhatsApp: pone a cero los no leidos y, si hay con que, manda a Meta
 * la confirmacion de lectura del ultimo mensaje del cliente (mejor esfuerzo).
 */
import { z } from "zod";
import * as Sentry from "@sentry/nextjs";
import { revalidatePath } from "next/cache";

import { createClient } from "@/lib/supabase/server";
import { enforce, readHeavyRateLimit, whatsappEnvioRateLimit } from "@/lib/rate-limit";
import { llaveDeCanal } from "@/lib/redes/llave-de-canal";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";
import { configuracionWhatsApp } from "@/lib/whatsapp/config";
import { enviarTextoWhatsApp, marcarLeidoWhatsApp, type ResultadoEnvioWhatsApp } from "@/lib/whatsapp/graph";
import {
  CODIGO_HAY_QUE_RECONECTAR,
  CODIGO_LLAVE_EN_DUDA,
  CODIGO_RESPUESTA_INESPERADA,
  CODIGO_SIN_CONFIGURAR,
  TEXTO_MAXIMO_WHATSAPP,
  mensajeParaUsuario,
} from "@/lib/whatsapp/presentacion";

const conversacionSchema = z.strictObject({ conversacionId: z.uuid() });

const responderSchema = z.strictObject({
  conversacionId: z.uuid(),
  texto: z
    .string()
    .trim()
    .min(1, "Escribe un mensaje.")
    .max(TEXTO_MAXIMO_WHATSAPP, `El mensaje no puede pasar de ${TEXTO_MAXIMO_WHATSAPP} caracteres.`),
});

const envioPreparado = {
  mensaje_id: z.uuid(),
  phone_number_id: z.string().regex(/^[0-9]{5,32}$/),
  texto: z.string().min(1).max(TEXTO_MAXIMO_WHATSAPP),
};

/** Se contesta al numero; solo sin el, al identificador que da Meta. */
const preparadoSchema = z.union([
  z.looseObject({ ...envioPreparado, wa_id: z.string().regex(/^[1-9][0-9]{6,15}$/) }),
  z.looseObject({ ...envioPreparado, wa_id: z.null(), bsuid: z.string().regex(/^[A-Z]{2}\.(?:ENT\.)?[A-Za-z0-9]{1,128}$/) }),
]);

export type ResultadoResponder = { ok: true; mensajeId: string } | { ok: false; error: string };

const MENSAJE_GENERICO = "No se pudo enviar el mensaje. Intenta de nuevo en un momento.";

/** Codigos cuyos mensajes escribimos nosotros en SQL, pensados para la persona. */
const CODIGOS_CON_MENSAJE_PROPIO = new Set(["22023", "55000", "P0002"]);

/** Los del dia a dia (ventana, destinatario, ritmo) y el que arregla el vendedor (volver a conectar): no son incidentes. */
const CODIGOS_ESPERADOS_DE_META = new Set([131047, 131030, 131026, 131056, 131021, 131048, 131049, CODIGO_HAY_QUE_RECONECTAR]);

/** La llave es de la cuenta por la que se pregunto. Si al preparar el envio ya es otra, con esa no se manda. */
const LA_CUENTA_CAMBIO: ResultadoEnvioWhatsApp = {
  ok: false,
  codigo: CODIGO_LLAVE_EN_DUDA,
  detalle: "La cuenta cambio despues de pedir su llave",
  mensajeUsuario: mensajeParaUsuario(CODIGO_LLAVE_EN_DUDA),
  sinConfirmar: false,
};

/**
 * El token o sus permisos: los «Authorization errors» de la tabla de Meta (0, 3,
 * 10, 190 y 200-299) y 131005, que significa lo mismo. Los arregla el equipo en
 * Meta, y con el mismo token tampoco saldria una respuesta: por eso se avisan.
 */
function esRechazoDelToken(codigo: number): boolean {
  return [0, 3, 10, 190, 131005].includes(codigo) || (codigo >= 200 && codigo <= 299);
}

function mensajeDeErrorRpc(error: { code?: string; message?: string }, paso: string): string {
  if (error.code === "42501") return "Necesitas iniciar sesión.";
  if (error.code && CODIGOS_CON_MENSAJE_PROPIO.has(error.code) && error.message) return error.message;
  Sentry.captureException(error, { tags: { action: "responderWhatsApp", paso } });
  return MENSAJE_GENERICO;
}

function revalidarBandeja(conversacionId: string) {
  revalidatePath("/chat");
  revalidatePath(`/chat/whatsapp/${conversacionId}`);
}

type Supabase = Awaited<ReturnType<typeof createClient>>;

/**
 * La cuenta de WhatsApp de la tienda, que solo tiene una. Con todas sus columnas, porque
 * `origen` no esta en la base de antes de 20261228000000.
 */
const leerCuenta = (supabase: Supabase, tienda: string) =>
  supabase.from("canales_whatsapp").select("*").eq("negocio_id", tienda).maybeSingle();

/**
 * Cierra el envio y deja rastro si la base no lo acepto. Devuelve si quedo cerrado.
 *
 * Un fallo se intenta una vez mas: si no, el mensaje se queda «sin confirmar»
 * hasta que Meta avise de su estado.
 */
async function cerrar(
  supabase: Supabase,
  args: { p_mensaje_id: string; p_wamid?: string; p_error_codigo?: number; p_error_detalle?: string },
  paso: string,
): Promise<boolean> {
  const primero = await supabase.rpc("cerrar_envio_whatsapp", args);
  const { data, error } = primero.error ? await supabase.rpc("cerrar_envio_whatsapp", args) : primero;
  if (error) {
    Sentry.captureException(error, { tags: { action: "responderWhatsApp", paso } });
    return false;
  }
  if (data !== true && !primero.error && !args.p_wamid) {
    // Ya no estaba pendiente. Con el wamid es normal: el aviso de Meta llego antes y
    // lo confirmo. En el segundo intento tambien: el primero lo cerro y se perdio la
    // respuesta. Si Meta lo rechazo, no deberia pasar.
    Sentry.captureMessage("cerrar_envio_whatsapp no encontro el mensaje pendiente", {
      level: "warning",
      tags: { action: "responderWhatsApp", paso },
    });
    return false;
  }
  return true;
}

export async function responderWhatsApp(input: unknown): Promise<ResultadoResponder> {
  if (!BANDEJA_WHATSAPP_ACTIVA) return { ok: false, error: "La bandeja de WhatsApp no está disponible." };

  const parsed = responderSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Datos inválidos." };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Necesitas iniciar sesión." };

  const freno = await enforce(whatsappEnvioRateLimit, `wa-envio:${user.id}`);
  if (!freno.ok) return { ok: false, error: freno.error };

  const { data: cuenta, error: errorCuenta } = await leerCuenta(supabase, user.id);
  if (errorCuenta) return { ok: false, error: mensajeDeErrorRpc(errorCuenta, "cuenta") };
  if (!cuenta) return { ok: false, error: "No se encontró la conversación." };
  const llave = await llaveDeCanal(cuenta, "whatsapp", user.id);
  if (!llave.ok) return { ok: false, error: llave.codigo === null ? MENSAJE_GENERICO : mensajeParaUsuario(llave.codigo) };

  const { data: preparadoCrudo, error: errorPreparar } = await supabase.rpc("preparar_envio_whatsapp", {
    p_conversacion_id: parsed.data.conversacionId,
    p_texto: parsed.data.texto,
  });
  if (errorPreparar) return { ok: false, error: mensajeDeErrorRpc(errorPreparar, "preparar") };

  const preparado = preparadoSchema.safeParse(preparadoCrudo);
  if (!preparado.success) {
    Sentry.captureMessage("preparar_envio_whatsapp devolvio una forma inesperada", {
      level: "error",
      tags: { action: "responderWhatsApp", paso: "preparar" },
    });
    // Si al menos hay un id de mensaje, no se deja 'pendiente' para siempre.
    const posibleId = z.object({ mensaje_id: z.uuid() }).loose().safeParse(preparadoCrudo);
    if (posibleId.success) {
      await cerrar(
        supabase,
        { p_mensaje_id: posibleId.data.mensaje_id, p_error_codigo: CODIGO_RESPUESTA_INESPERADA, p_error_detalle: "preparar_envio_whatsapp devolvio una forma inesperada" },
        "cerrar-inesperado",
      );
      revalidarBandeja(parsed.data.conversacionId);
    }
    return { ok: false, error: mensajeParaUsuario(CODIGO_RESPUESTA_INESPERADA) };
  }
  const { mensaje_id: mensajeId, phone_number_id: phoneNumberId, texto } = preparado.data;
  const destinatario = preparado.data.wa_id === null ? { bsuid: preparado.data.bsuid } : { waId: preparado.data.wa_id };

  const config = llave.cliente ?? configuracionWhatsApp();
  if (!config) {
    // Se deja constancia del fallo en el mensaje (queda 'fallido', no 'pendiente').
    await cerrar(
      supabase,
      { p_mensaje_id: mensajeId, p_error_codigo: CODIGO_SIN_CONFIGURAR, p_error_detalle: "Servidor sin WHATSAPP_ACCESS_TOKEN" },
      "cerrar-sin-config",
    );
    Sentry.captureMessage("Bandeja de WhatsApp: falta WHATSAPP_ACCESS_TOKEN en el servidor", {
      level: "error",
      tags: { action: "responderWhatsApp" },
    });
    revalidarBandeja(parsed.data.conversacionId);
    return { ok: false, error: mensajeParaUsuario(CODIGO_SIN_CONFIGURAR) };
  }

  const esOtraCuenta = llave.cliente !== null && cuenta.phone_number_id !== phoneNumberId;
  const envio = esOtraCuenta
    ? LA_CUENTA_CAMBIO
    : await enviarTextoWhatsApp(config, { phoneNumberId, ...destinatario, texto, idPropio: mensajeId });

  if (!envio.ok && envio.sinConfirmar) {
    // No se sabe si salio: queda 'pendiente' (la bandeja lo pinta como
    // "Sin confirmar") y NO se invita a reenviar. Si Meta lo mando, el webhook lo
    // confirma con su primer estado. Se avisa a Sentry por si se repite.
    const codigo = String(envio.codigo ?? "sin-codigo");
    Sentry.captureMessage("WhatsApp: envio sin confirmar", {
      level: "warning",
      // Un problema por codigo: las fallas que Meta reconoce no se esconden en un corte de red viejo.
      fingerprint: ["whatsapp_envio_sin_confirmar", codigo],
      tags: { action: "responderWhatsApp", paso: "enviar", codigo },
      extra: { mensajeId, detalle: envio.detalle },
    });
    revalidarBandeja(parsed.data.conversacionId);
    return { ok: false, error: envio.mensajeUsuario };
  }

  const cerrado = await cerrar(
    supabase,
    envio.ok
      ? { p_mensaje_id: mensajeId, p_wamid: envio.wamid }
      : { p_mensaje_id: mensajeId, p_error_codigo: envio.codigo ?? undefined, p_error_detalle: envio.detalle },
    "cerrar",
  );

  revalidarBandeja(parsed.data.conversacionId);

  if (!envio.ok) {
    if (envio.codigo === null || !CODIGOS_ESPERADOS_DE_META.has(envio.codigo)) {
      Sentry.captureMessage(`WhatsApp rechazo un envio (${envio.codigo ?? "sin codigo"})`, {
        level: "warning",
        tags: { action: "responderWhatsApp", codigo: String(envio.codigo ?? "sin-codigo") },
        extra: { detalle: envio.detalle },
      });
    }
    return { ok: false, error: envio.mensajeUsuario };
  }

  if (!cerrado) {
    // El mensaje SI salio en Meta; lo que no quedo es el registro. Se dice la
    // verdad: salio, y la bandeja lo mostrara sin confirmar (Sentry ya tiene
    // el error).
    return { ok: true, mensajeId };
  }

  return { ok: true, mensajeId };
}

export async function marcarLeidaWhatsApp(input: unknown): Promise<{ ok: boolean }> {
  if (!BANDEJA_WHATSAPP_ACTIVA) return { ok: false };

  const parsed = conversacionSchema.safeParse(input);
  if (!parsed.success) return { ok: false };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false };

  const freno = await enforce(readHeavyRateLimit, `wa-leida:${user.id}`);
  if (!freno.ok) return { ok: false };

  const { data: wamid, error } = await supabase.rpc("marcar_leida_conversacion_whatsapp", {
    p_conversacion_id: parsed.data.conversacionId,
  });
  if (error) {
    if (error.code !== "42501") Sentry.captureException(error, { tags: { action: "marcarLeidaWhatsApp" } });
    return { ok: false };
  }

  revalidatePath("/chat");

  // Palomitas azules para el cliente: mejor esfuerzo, sin bloquear la pantalla
  // si Meta no responde. Hace falta el numero del negocio, que esta en su cuenta.
  if (wamid) {
    const { data: cuenta } = await leerCuenta(supabase, user.id);
    const llave = cuenta && (await llaveDeCanal(cuenta, "whatsapp", user.id));
    const config = llave?.ok ? (llave.cliente ?? configuracionWhatsApp()) : null;
    if (cuenta && config) {
      const lectura = await marcarLeidoWhatsApp(config, { phoneNumberId: cuenta.phone_number_id, wamid });
      if (!lectura.ok && lectura.codigo !== null && esRechazoDelToken(lectura.codigo)) {
        Sentry.captureMessage(`WhatsApp rechazo la confirmacion de lectura (${lectura.codigo})`, {
          level: "warning",
          tags: { action: "marcarLeidaWhatsApp", codigo: String(lectura.codigo) },
          extra: { detalle: lectura.detalle },
        });
      }
    }
  }

  return { ok: true };
}
