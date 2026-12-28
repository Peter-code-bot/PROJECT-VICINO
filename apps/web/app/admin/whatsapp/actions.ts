"use server";

/**
 * Admin: conectar el numero de WhatsApp (phone_number_id de Meta) a un negocio,
 * pausarlo/reactivarlo y desconectarlo. En el piloto el numero es el de prueba
 * de Meta y lo conecta el equipo; cada RPC vuelve a comprobar el rol admin
 * dentro de la transaccion, asi que aqui solo se valida y se traduce el error.
 * El que conecto su tienda desde «Mis redes» aqui solo se pausa; cuando ella ya lo
 * desconecto, se puede quitar.
 */
import { z } from "zod";
import { revalidatePath } from "next/cache";

import { esDelEquipo } from "@/lib/redes/conexiones";
import { buscarNegocio, sesionDeAdmin, traducirError, usuarioDeNegocio, type EstadoConexion } from "./apoyo";

const conectarSchema = z.strictObject({
  username: usuarioDeNegocio,
  phoneNumberId: z.string().trim().regex(/^[0-9]{5,32}$/, "El Phone number ID son solo dígitos (API Setup de Meta)."),
  wabaId: z.string().trim().regex(/^[0-9]{5,32}$/, "El WhatsApp Business Account ID son solo dígitos."),
  numeroMostrado: z
    .string()
    .trim()
    .max(24, "El número mostrado es demasiado largo.")
    .transform((v) => (v === "" ? null : v)),
});

const SOLO_SU_TIENDA = "Ese número lo conectó su tienda, y solo ella lo conecta o lo quita, desde «Mis redes».";
const YA_LO_SOLTO =
  "Ese número lo conectó su tienda, y ya lo desconectó. Ella lo puede volver a conectar desde «Mis redes». " +
  "Para conectarlo aquí, primero quítalo de la lista: se borran sus conversaciones.";

export async function conectarCanalWhatsApp(_anterior: EstadoConexion, formData: FormData): Promise<EstadoConexion> {
  const sesion = await sesionDeAdmin();
  if (!sesion.ok) return sesion;

  const parsed = conectarSchema.safeParse({
    username: formData.get("username") ?? "",
    phoneNumberId: formData.get("phone_number_id") ?? "",
    wabaId: formData.get("waba_id") ?? "",
    numeroMostrado: formData.get("numero_mostrado") ?? "",
  });
  if (!parsed.success) return { ok: false, mensaje: parsed.error.issues[0]?.message ?? "Datos inválidos." };

  const negocio = await buscarNegocio(sesion.supabase, parsed.data.username, "conectarCanalWhatsApp");
  if (!negocio.ok) return negocio;

  // El que conecto su tienda sigue siendo de su tienda aunque se guarde aqui: si lo solto, no quedaria conectado.
  const { data: numero, error: alLeer } = await sesion.supabase
    .from("canales_whatsapp")
    .select("*")
    .eq("phone_number_id", parsed.data.phoneNumberId)
    .maybeSingle();
  if (alLeer) return { ok: false, mensaje: traducirError(alLeer, "conectarCanalWhatsApp") };
  if (numero && !esDelEquipo(numero)) return { ok: false, mensaje: numero.conexion === "desconectada" ? YA_LO_SOLTO : SOLO_SU_TIENDA };

  const { error } = await sesion.supabase.rpc("conectar_canal_whatsapp", {
    p_negocio_id: negocio.id,
    p_phone_number_id: parsed.data.phoneNumberId,
    p_waba_id: parsed.data.wabaId,
    p_numero_mostrado: parsed.data.numeroMostrado ?? undefined,
  });
  if (error) return { ok: false, mensaje: traducirError(error, "conectarCanalWhatsApp") };

  revalidatePath("/admin/whatsapp");
  return { ok: true, mensaje: `Número conectado a ${negocio.nombre}.` };
}

export async function cambiarEstadoCanalWhatsApp(canalId: string, activo: boolean): Promise<EstadoConexion> {
  const sesion = await sesionDeAdmin();
  if (!sesion.ok) return sesion;

  const id = z.uuid().safeParse(canalId);
  if (!id.success || typeof activo !== "boolean") return { ok: false, mensaje: "Datos inválidos." };

  const { data, error } = await sesion.supabase.rpc("cambiar_estado_canal_whatsapp", {
    p_canal_id: id.data,
    p_activo: activo,
  });
  if (error) return { ok: false, mensaje: traducirError(error, "cambiarEstadoCanalWhatsApp") };
  if (!data) return { ok: false, mensaje: "No se encontró ese número." };

  revalidatePath("/admin/whatsapp");
  return {
    ok: true,
    mensaje: activo
      ? "Número reactivado: el negocio ya puede responder."
      : "Número pausado: el negocio no puede responder; lo que le llegue se sigue guardando.",
  };
}

export async function eliminarCanalWhatsApp(canalId: string): Promise<EstadoConexion> {
  const sesion = await sesionDeAdmin();
  if (!sesion.ok) return sesion;

  const id = z.uuid().safeParse(canalId);
  if (!id.success) return { ok: false, mensaje: "Datos inválidos." };

  // Con «*»: `origen` llega con la migracion 20261228000000.
  const { data: numero, error: alLeer } = await sesion.supabase.from("canales_whatsapp").select("*").eq("id", id.data).maybeSingle();
  if (alLeer) return { ok: false, mensaje: traducirError(alLeer, "eliminarCanalWhatsApp") };
  if (!numero) return { ok: false, mensaje: "No se encontró ese número." };
  // Desconectarlo aqui borraria sus conversaciones: eso solo lo decide su dueño. El que ya solto se quita cuando ella lo
  // pide: mientras siga aqui no puede conectar otro.
  const yaDesconectado = numero.conexion === "desconectada";
  if (!esDelEquipo(numero) && !yaDesconectado) {
    return { ok: false, mensaje: "Este número lo conectó su tienda: solo ella lo desconecta, desde «Mis redes». Aquí lo puedes pausar." };
  }

  const { data, error } = await sesion.supabase.rpc("eliminar_canal_whatsapp", { p_canal_id: id.data });
  if (error) return { ok: false, mensaje: traducirError(error, "eliminarCanalWhatsApp") };
  if (!data) return { ok: false, mensaje: "No se encontró ese número." };

  revalidatePath("/admin/whatsapp");
  return { ok: true, mensaje: `Número ${yaDesconectado ? "quitado" : "desconectado"}; sus conversaciones y mensajes se borraron.` };
}
