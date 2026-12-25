"use server";

/**
 * Borrar un mensaje o una conversacion de WhatsApp, Instagram o Messenger. Solo en VICINO: en la
 * app de la otra persona sigue. Lo hace la base (20261229000400) con la sesion de la tienda, que
 * solo alcanza lo suyo. Lo que ya no estaba cuenta como borrado: repetirlo no hace daño.
 */
import { revalidatePath } from "next/cache";
import * as Sentry from "@sentry/nextjs";
import { z } from "zod";

import { enforce, writeRateLimit } from "@/lib/rate-limit";
import { BANDEJA_META_ACTIVA } from "@/lib/redes/bandera";
import { REDES_CONECTABLES } from "@/lib/redes/estados-de-conexion";
import { createClient } from "@/lib/supabase/server";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";

const conversacionSchema = z.strictObject({ red: z.enum(REDES_CONECTABLES), conversacionId: z.uuid() });
const mensajeSchema = conversacionSchema.extend({ mensajeId: z.uuid() });
/** `hasta`: la hora de lo ultimo que se veia, tal como la da la base. Lo que la persona escribio despues se queda. */
const enteraSchema = conversacionSchema.extend({ hasta: z.iso.datetime({ offset: true }) });

export type ResultadoBorrar = { ok: true } | { error: string };

const NO_SE_PUDO = "No se pudo borrar. Inténtalo de nuevo en un momento.";

type Supabase = Awaited<ReturnType<typeof createClient>>;
type Conversacion = z.infer<typeof conversacionSchema>;

async function borrar<Que extends Conversacion>(
  pedido: z.ZodSafeParseResult<Que>,
  enLaBase: (supabase: Supabase, que: Que) => PromiseLike<{ error: { code: string; message: string } | null }>,
): Promise<ResultadoBorrar> {
  if (!pedido.success) return { error: NO_SE_PUDO };
  const { red, conversacionId } = pedido.data;
  if (!(red === "whatsapp" ? BANDEJA_WHATSAPP_ACTIVA : BANDEJA_META_ACTIVA)) return { error: "Esta bandeja no está disponible." };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Necesitas iniciar sesión." };
  const freno = await enforce(writeRateLimit, `redes-borrar:${user.id}`);
  if (!freno.ok) return { error: freno.error };

  const { error } = await enLaBase(supabase, pedido.data);
  if (error) {
    if (error.code === "42501") return { error: "Necesitas iniciar sesión." };
    // El que todavia se esta mandando: lo explica la base.
    if (error.code === "55000") return { error: error.message };
    Sentry.captureException(error, { tags: { action: "borrarEnLaRed", red } });
    return { error: NO_SE_PUDO };
  }
  revalidatePath("/chat");
  revalidatePath(`/chat/${red === "whatsapp" ? "whatsapp" : "redes"}/${conversacionId}`);
  return { ok: true };
}

export async function borrarMensajeDeRed(input: unknown): Promise<ResultadoBorrar> {
  return borrar(mensajeSchema.safeParse(input), (supabase, { red, mensajeId }) =>
    supabase.rpc("borrar_mensaje_de_red", { p_red: red, p_mensaje_id: mensajeId }));
}

export async function borrarConversacionDeRed(input: unknown): Promise<ResultadoBorrar> {
  return borrar(enteraSchema.safeParse(input), (supabase, { red, conversacionId, hasta }) =>
    supabase.rpc("borrar_conversacion_de_red", { p_red: red, p_conversacion_id: conversacionId, p_hasta: hasta }));
}
