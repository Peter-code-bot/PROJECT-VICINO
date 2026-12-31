"use server";

/**
 * Admin: atender a quien pide que se borre lo suyo y no tiene cuenta de VICINO. Encontrar la conversación de quien le
 * escribió a una tienda, vaciarla, y cerrar la solicitud de quien no tenía nada aquí.
 *
 * Las tres piden la clave de seguridad del panel, y las hace el servidor a nombre de quien administra: la base vuelve a
 * mirar su rol y anota quién fue. Lo que dicen los mensajes no llega aquí.
 */
import { revalidatePath } from "next/cache";
import { cleanDisplayName, formatDate } from "@vicino/shared";
import { z } from "zod";

import { PANEL_DE_REDES_ACTIVO } from "@/lib/redes/bandera-lista";
import { NOMBRE_DE_RED } from "@/lib/redes/presentacion";
import { createAdminClient } from "@/lib/supabase/admin";
import { sesionDeAdmin, traducirError, type ConClave, type EstadoConexion } from "../whatsapp/apoyo";

const RED = z.enum(["instagram", "messenger", "whatsapp"]);
const NOMBRES = { ...NOMBRE_DE_RED, whatsapp: "WhatsApp" };
const DATOS_INVALIDOS = { ok: false, mensaje: "Datos inválidos." };

/** La misma regla de la base: una de todos los días saldría en conversaciones de otras personas. */
const palabraInventada = z.string().trim().regex(/^\S{8,40}$/);
const conversacionSchema = z.object({ red: RED, id: z.uuid() });
const encontradasSchema = z.object({
  demasiadas: z.boolean(),
  conversaciones: z.array(z.object({
    id: z.string(),
    red: RED,
    tienda: z.string(),
    nombre: z.string().nullable(),
    usuario: z.string().nullable(),
    termina_en: z.string().nullable(),
    escribio_at: z.string(),
  })),
});

export interface ConversacionEncontrada {
  id: string;
  red: string;
  quien: string;
  /** Su red, la tienda y lo demás que ayuda a reconocerla. */
  detalle: string;
}

const sesionDelPanel = async (conClave: ConClave): ReturnType<typeof sesionDeAdmin> =>
  PANEL_DE_REDES_ACTIVO ? sesionDeAdmin(conClave) : { ok: false, mensaje: "Esto no está disponible." };

export async function buscarConversacion(palabra: string, clave: string): Promise<EstadoConexion & { conversaciones?: ConversacionEncontrada[] }> {
  // Antes que la clave: cada vez que se comprueba cuenta para su tope, aunque sea la buena.
  const buscada = palabraInventada.safeParse(palabra);
  if (!buscada.success) return { ok: false, mensaje: "Usa una sola palabra inventada, de 8 a 40 letras." };
  const sesion = await sesionDelPanel({ clave, accion: "buscar_conversacion_para_vaciar" });
  if (!sesion.ok) return sesion;

  const { data, error } = await createAdminClient().rpc("buscar_conversacion_para_vaciar", { p_actor_id: sesion.quien, p_palabra: buscada.data });
  if (error) return { ok: false, mensaje: traducirError(error, "buscarConversacion") };
  const { demasiadas, conversaciones } = encontradasSchema.parse(data);
  if (demasiadas) return { ok: false, mensaje: "Esa palabra sale en muchas conversaciones. Pídele otra, inventada." };
  if (conversaciones.length === 0) {
    return { ok: false, mensaje: "No salió ninguna. Revisa la palabra y que la haya mandado hace menos de 7 días. Si la tienda ya desconectó esa red, sigue la guía." };
  }
  return {
    ok: true,
    mensaje: conversaciones.length === 1 ? "Salió una conversación." : `Salieron ${conversaciones.length} conversaciones.`,
    conversaciones: conversaciones.map(({ id, red, tienda, nombre, usuario, termina_en, escribio_at }) => ({
      id,
      red,
      quien: nombre ? cleanDisplayName(nombre) : usuario ? `@${usuario}` : "Sin nombre",
      detalle: [
        NOMBRES[red], cleanDisplayName(tienda), nombre && usuario ? `@${usuario}` : null,
        termina_en ? `número que termina en ${termina_en}` : null, formatDate(escribio_at),
      ].filter(Boolean).join(" · "),
    })),
  };
}

export async function vaciarConversacion(red: string, conversacionId: string, clave: string): Promise<EstadoConexion> {
  const cual = conversacionSchema.safeParse({ red, id: conversacionId });
  if (!cual.success) return DATOS_INVALIDOS;
  const sesion = await sesionDelPanel({ clave, accion: "vaciar_conversacion_de_red" });
  if (!sesion.ok) return sesion;

  const { error } = await createAdminClient().rpc("vaciar_conversacion_de_red", { p_actor_id: sesion.quien, p_red: cual.data.red, p_conversacion_id: cual.data.id });
  if (error) return { ok: false, mensaje: traducirError(error, "vaciarConversacion") };
  return { ok: true, mensaje: "Conversación vaciada. Ya le puedes contestar que se borró." };
}

export async function cerrarSolicitud(codigo: string, clave: string): Promise<EstadoConexion> {
  const cual = z.string().regex(/^[0-9a-f]{32}$/).safeParse(codigo);
  if (!cual.success) return DATOS_INVALIDOS;
  const sesion = await sesionDelPanel({ clave, accion: "cerrar_solicitud_de_borrado" });
  if (!sesion.ok) return sesion;

  const { error } = await createAdminClient().rpc("cerrar_solicitud_de_borrado", { p_actor_id: sesion.quien, p_codigo: cual.data });
  if (error) return { ok: false, mensaje: traducirError(error, "cerrarSolicitud") };
  revalidatePath("/admin/redes");
  return { ok: true, mensaje: "Solicitud cerrada. Su página ya dice que se terminó." };
}
