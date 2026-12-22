"use server";

/**
 * Admin: conectar la pagina de Facebook de un negocio (Messenger) con el Instagram
 * profesional que tenga vinculado, pausar una de esas cuentas y desconectarla. Del
 * formulario salen solo el negocio y el identificador de la pagina; lo demas lo dice
 * Meta.
 */
import { revalidatePath } from "next/cache";
import * as Sentry from "@sentry/nextjs";
import { z } from "zod";

import { BANDEJA_META_ACTIVA } from "@/lib/redes/bandera";
import { configuracionMeta } from "@/lib/redes/config";
import {
  clienteDePagina,
  leerPagina,
  quitarSuscripcion,
  suscribirPagina,
  type FalloDeMeta,
  type PaginaDeFacebook,
} from "@/lib/redes/graph";
import { NOMBRE_DE_RED, type Red } from "@/lib/redes/presentacion";
import { buscarNegocio, sesionDeAdmin, traducirError, usuarioDeNegocio, type EstadoConexion } from "../whatsapp/apoyo";

const conectarSchema = z.strictObject({
  username: usuarioDeNegocio,
  paginaId: z.string().trim().regex(/^[0-9]{5,32}$/, "El identificador de la página son solo dígitos."),
});

const desconectadaSchema = z.looseObject({ pagina_id: z.string(), quedan: z.boolean() });

/** Apagada, su pantalla no existe; sus acciones tampoco. */
const sesionDeBandeja = async (): ReturnType<typeof sesionDeAdmin> =>
  BANDEJA_META_ACTIVA ? sesionDeAdmin() : { ok: false, mensaje: "La bandeja de Instagram y Messenger no está disponible." };

/** Con el codigo: es lo que dice si falta un permiso o si vencio el token. */
const porQue = ({ codigo, detalle }: FalloDeMeta): string => (codigo === null ? detalle : `${detalle} (código ${codigo})`);

/** Las cuentas de una pagina: ella misma, que es su Messenger, y su Instagram. */
function cuentasDe(paginaId: string, { nombre, instagram }: PaginaDeFacebook): Array<{ red: Red; id: string; nombre: string | null }> {
  const messenger = { red: "messenger", id: paginaId, nombre } as const;
  if (!instagram) return [messenger];
  return [messenger, { red: "instagram", id: instagram.id, nombre: instagram.usuario ? `@${instagram.usuario}` : nombre }];
}

export async function conectarPagina(_anterior: EstadoConexion, formData: FormData): Promise<EstadoConexion> {
  const sesion = await sesionDeBandeja();
  if (!sesion.ok) return sesion;

  const parsed = conectarSchema.safeParse({ username: formData.get("username") ?? "", paginaId: formData.get("pagina_id") ?? "" });
  if (!parsed.success) return { ok: false, mensaje: parsed.error.issues[0]?.message ?? "Datos inválidos." };
  const { username, paginaId } = parsed.data;

  const negocio = await buscarNegocio(sesion.supabase, username, "conectarPagina");
  if (!negocio.ok) return negocio;

  const cliente = configuracionMeta();
  if (!cliente) return { ok: false, mensaje: "Falta el token de Meta en el servidor (META_ACCESS_TOKEN o WHATSAPP_ACCESS_TOKEN)." };
  const leida = await leerPagina(cliente, paginaId);
  if (!leida.ok) return { ok: false, mensaje: `Meta no dejó leer esa página: ${porQue(leida)}` };

  const conectadas: string[] = [];
  const problemas: string[] = [];
  for (const cuenta of cuentasDe(paginaId, leida.pagina)) {
    const { error } = await sesion.supabase.rpc("conectar_canal_meta", {
      p_negocio_id: negocio.id,
      p_plataforma: cuenta.red,
      p_cuenta_id: cuenta.id,
      p_pagina_id: paginaId,
      p_nombre_mostrado: cuenta.nombre ?? undefined,
    });
    if (error) problemas.push(`${NOMBRE_DE_RED[cuenta.red]}: ${traducirError(error, "conectarPagina")}`);
    else conectadas.push(NOMBRE_DE_RED[cuenta.red]);
  }
  if (conectadas.length === 0) return { ok: false, mensaje: problemas.join(" ") };
  revalidatePath("/admin/redes");

  // Al final: un aviso que llegue antes de guardar su cuenta se pierde.
  const avisos = await suscribirPagina(leida.cliente, paginaId);
  if (!avisos.ok) problemas.push(`Meta no activó los avisos de la página: ${porQue(avisos)}. Conéctala otra vez.`);

  const hecho = `${conectadas.join(" e ")} ${conectadas.length > 1 ? "conectados" : "conectado"} a ${negocio.nombre}.`;
  if (problemas.length > 0) return { ok: false, mensaje: [hecho, ...problemas].join(" ") };
  return {
    ok: true,
    mensaje: leida.pagina.instagram ? hecho : `${hecho} La página no tiene un Instagram profesional vinculado, o falta el permiso para verlo.`,
  };
}

export async function cambiarEstadoCanalMeta(canalId: string, activo: boolean): Promise<EstadoConexion> {
  const sesion = await sesionDeBandeja();
  if (!sesion.ok) return sesion;
  const id = z.uuid().safeParse(canalId);
  if (!id.success || typeof activo !== "boolean") return { ok: false, mensaje: "Datos inválidos." };

  const { data, error } = await sesion.supabase.rpc("cambiar_estado_canal_meta", { p_canal_id: id.data, p_activo: activo });
  if (error) return { ok: false, mensaje: traducirError(error, "cambiarEstadoCanalMeta") };
  if (!data) return { ok: false, mensaje: "No se encontró esa cuenta." };

  revalidatePath("/admin/redes");
  return {
    ok: true,
    mensaje: activo
      ? "Cuenta reactivada: el negocio ya puede responder."
      : "Cuenta pausada: el negocio no puede responder; lo que le llegue se sigue guardando.",
  };
}

export async function eliminarCanalMeta(canalId: string): Promise<EstadoConexion> {
  const sesion = await sesionDeBandeja();
  if (!sesion.ok) return sesion;
  const id = z.uuid().safeParse(canalId);
  if (!id.success) return { ok: false, mensaje: "Datos inválidos." };

  const { data, error } = await sesion.supabase.rpc("eliminar_canal_meta", { p_canal_id: id.data });
  if (error) return { ok: false, mensaje: traducirError(error, "eliminarCanalMeta") };
  if (!data) return { ok: false, mensaje: "No se encontró esa cuenta." };
  revalidatePath("/admin/redes");

  const { pagina_id: paginaId, quedan } = desconectadaSchema.parse(data);
  const hecho = "Cuenta desconectada; sus conversaciones y mensajes se borraron.";
  const fallo = quedan ? null : await quitarAvisos(paginaId);
  if (!fallo) return { ok: true, mensaje: hecho };
  // La cuenta ya no esta en la pantalla: aqui queda de que pagina hay que quitarlos.
  Sentry.captureMessage("Meta no quito los avisos de una pagina desconectada", {
    level: "warning",
    tags: { action: "eliminarCanalMeta", codigo: String(fallo.codigo) },
    extra: { paginaId, detalle: fallo.detalle },
  });
  return { ok: true, mensaje: `${hecho} Meta no quitó los avisos de su página: seguirán llegando, pero no se guardan.` };
}

/** `null` si Meta deja de avisar de esa pagina. */
async function quitarAvisos(paginaId: string): Promise<FalloDeMeta | null> {
  const config = configuracionMeta();
  if (!config) return { ok: false, codigo: null, detalle: "Servidor sin token de Meta" };
  const pagina = await clienteDePagina(config, paginaId);
  const quitada = pagina.ok ? await quitarSuscripcion(pagina.cliente, paginaId) : pagina;
  return quitada.ok ? null : quitada;
}
