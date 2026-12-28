"use server";

/**
 * Admin: conectar la pagina de Facebook de un negocio (Messenger) con el Instagram
 * profesional que tenga vinculado, pausar una de esas cuentas y desconectarla. Del
 * formulario salen solo el negocio y el identificador de la pagina; lo demas lo dice
 * Meta. Y decir que tiendas pueden conectar las suyas ellas mismas, las de una lista o
 * todas, con la clave de seguridad del panel: esas cuentas aqui solo se pausan, porque
 * son de quien las conecto. La que su tienda ya solto se quita cuando ella lo pide.
 */
import { revalidatePath } from "next/cache";
import * as Sentry from "@sentry/nextjs";
import { z } from "zod";

import { quitarAvisos } from "@/lib/redes/avisos";
import { BANDEJA_META_ACTIVA } from "@/lib/redes/bandera";
import { LISTA_DE_TIENDAS_ACTIVA } from "@/lib/redes/bandera-lista";
import { esDelEquipo } from "@/lib/redes/conexiones";
import { configuracionMeta } from "@/lib/redes/config";
import {
  leerPagina,
  suscribirPagina,
  type FalloDeMeta,
  type PaginaDeFacebook,
} from "@/lib/redes/graph";
import { NOMBRE_DE_RED, type Red } from "@/lib/redes/presentacion";
import { createAdminClient } from "@/lib/supabase/admin";
import { buscarNegocio, sesionDeAdmin, traducirError, usuarioDeNegocio, type ConClave, type EstadoConexion } from "../whatsapp/apoyo";

const conectarSchema = z.strictObject({
  username: usuarioDeNegocio,
  paginaId: z.string().trim().regex(/^[0-9]{5,32}$/, "El identificador de la página son solo dígitos."),
});

const desconectadaSchema = z.looseObject({ pagina_id: z.string(), quedan: z.boolean() });

const LA_CONECTO_SU_TIENDA = "esa cuenta la conectó su tienda, y solo ella la conecta o la quita, desde «Mis redes».";
const YA_LA_SOLTO =
  "esa cuenta la conectó su tienda, y ya la desconectó. Ella la puede volver a conectar desde «Mis redes». " +
  "Para conectarla aquí, primero quítala de la lista: se borran sus conversaciones.";

/** Apagada, su pantalla no existe; sus acciones tampoco. */
const sesionDeBandeja = async (): ReturnType<typeof sesionDeAdmin> =>
  BANDEJA_META_ACTIVA ? sesionDeAdmin() : { ok: false, mensaje: "La bandeja de Instagram y Messenger no está disponible." };

type Supabase = Extract<Awaited<ReturnType<typeof sesionDeAdmin>>, { ok: true }>["supabase"];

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

  // La que conecto su tienda sigue siendo de su tienda aunque se guarde aqui: si la solto, no quedaria conectada.
  const { data: yaTiene, error: alLeer } = await sesion.supabase.from("canales_meta").select("*").eq("negocio_id", negocio.id);
  if (alLeer) return { ok: false, mensaje: traducirError(alLeer, "conectarPagina") };
  const deSuTienda = yaTiene.filter((canal) => !esDelEquipo(canal));

  const conectadas: string[] = [];
  const problemas: string[] = [];
  for (const cuenta of cuentasDe(paginaId, leida.pagina)) {
    const suya = deSuTienda.find((canal) => canal.plataforma === cuenta.red && canal.cuenta_id === cuenta.id);
    if (suya) {
      problemas.push(`${NOMBRE_DE_RED[cuenta.red]}: ${suya.conexion === "desconectada" ? YA_LA_SOLTO : LA_CONECTO_SU_TIENDA}`);
      continue;
    }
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

/** `quedan` cuenta tambien las que su tienda ya solto, que no necesitan los avisos de la pagina. Sin saberlo, se dejan. */
async function sigueEnUso(supabase: Supabase, paginaId: string): Promise<boolean> {
  const { data, error } = await supabase.from("canales_meta").select("*").eq("pagina_id", paginaId);
  if (error) Sentry.captureException(error, { tags: { action: "eliminarCanalMeta", step: "sigue_en_uso" } });
  return !data || data.some(({ conexion }) => conexion !== "desconectada");
}

export async function eliminarCanalMeta(canalId: string): Promise<EstadoConexion> {
  const sesion = await sesionDeBandeja();
  if (!sesion.ok) return sesion;
  const id = z.uuid().safeParse(canalId);
  if (!id.success) return { ok: false, mensaje: "Datos inválidos." };

  const { data: cuenta, error: alLeer } = await sesion.supabase.from("canales_meta").select("*").eq("id", id.data).maybeSingle();
  if (alLeer) return { ok: false, mensaje: traducirError(alLeer, "eliminarCanalMeta") };
  if (!cuenta) return { ok: false, mensaje: "No se encontró esa cuenta." };
  // Desconectarla aqui borraria sus conversaciones: eso solo lo decide su dueño. La que ya solto se quita cuando ella lo
  // pide: mientras siga aqui no puede conectar otra.
  const yaDesconectada = cuenta.conexion === "desconectada";
  if (!esDelEquipo(cuenta) && !yaDesconectada) {
    return { ok: false, mensaje: "Esta cuenta la conectó su tienda: solo ella la desconecta, desde «Mis redes». Aquí la puedes pausar." };
  }

  const { data, error } = await sesion.supabase.rpc("eliminar_canal_meta", { p_canal_id: id.data });
  if (error) return { ok: false, mensaje: traducirError(error, "eliminarCanalMeta") };
  if (!data) return { ok: false, mensaje: "No se encontró esa cuenta." };
  revalidatePath("/admin/redes");
  // Sus avisos se pidieron quitar al soltarla, con el permiso de su tienda: el token de VICINO no llega a esa cuenta.
  if (yaDesconectada) return { ok: true, mensaje: "Cuenta quitada; sus conversaciones y mensajes se borraron." };

  const { pagina_id: paginaId, quedan } = desconectadaSchema.parse(data);
  const hecho = "Cuenta desconectada; sus conversaciones y mensajes se borraron.";
  const fallo = quedan && (await sigueEnUso(sesion.supabase, paginaId)) ? null : await quitarAvisos(paginaId);
  if (!fallo) return { ok: true, mensaje: hecho };
  // La cuenta ya no esta en la pantalla: aqui queda de que pagina hay que quitarlos.
  Sentry.captureMessage("Meta no quito los avisos de una pagina desconectada", {
    level: "warning",
    tags: { action: "eliminarCanalMeta", codigo: String(fallo.codigo) },
    extra: { paginaId, detalle: fallo.detalle },
  });
  return { ok: true, mensaje: `${hecho} Meta no quitó los avisos de su página: seguirán llegando, pero no se guardan.` };
}

/**
 * Quien puede conectar sus redes, de una en una o todas. Pide la clave del panel, y mientras nadie pueda conectar no se
 * enseña ni se cambia.
 *
 * Lo cambia el servidor. Con la sesion no se puede, aunque sea de un administrador: la base no sabe si se comprobo la
 * clave. Quien es si lo vuelve a mirar ella, y no viene del navegador.
 */
const sesionDeQuienHabilita = async (conClave: ConClave): ReturnType<typeof sesionDeAdmin> =>
  LISTA_DE_TIENDAS_ACTIVA ? sesionDeAdmin(conClave) : { ok: false, mensaje: "Conectar redes no está disponible." };

export async function habilitarTienda(usuario: string, clave: string): Promise<EstadoConexion> {
  // Antes que la clave: cada vez que se comprueba cuenta para su tope, aunque sea la buena.
  const username = usuarioDeNegocio.safeParse(typeof usuario === "string" ? usuario : "");
  if (!username.success) return { ok: false, mensaje: username.error.issues[0]?.message ?? "Datos inválidos." };
  const sesion = await sesionDeQuienHabilita({ clave, accion: "habilitar_redes_de_vendedor" });
  if (!sesion.ok) return sesion;

  const negocio = await buscarNegocio(sesion.supabase, username.data, "habilitarTienda");
  if (!negocio.ok) return negocio;
  const { error } = await createAdminClient().rpc("habilitar_redes_de_vendedor", { p_actor_id: sesion.quien, p_negocio_id: negocio.id, p_habilitado: true });
  if (error) return { ok: false, mensaje: traducirError(error, "habilitarTienda") };

  revalidatePath("/admin/redes");
  return { ok: true, mensaje: `${negocio.nombre} ya puede conectar sus redes.` };
}

export async function deshabilitarTienda(negocioId: string, clave: string): Promise<EstadoConexion> {
  const sesion = await sesionDeQuienHabilita({ clave, accion: "habilitar_redes_de_vendedor" });
  if (!sesion.ok) return sesion;
  const id = z.uuid().safeParse(negocioId);
  if (!id.success) return { ok: false, mensaje: "Datos inválidos." };

  const { error } = await createAdminClient().rpc("habilitar_redes_de_vendedor", { p_actor_id: sesion.quien, p_negocio_id: id.data, p_habilitado: false });
  if (error) return { ok: false, mensaje: traducirError(error, "deshabilitarTienda") };

  revalidatePath("/admin/redes");
  // «Ya no puede conectar» sería falso mientras esté abierto a todas.
  return { ok: true, mensaje: "Esa tienda ya no está en la lista. Las redes que ya tenía conectadas siguen igual." };
}

/** Deja conectar a cualquier tienda que cumpla las reglas de siempre, o vuelve a dejar solo a las de la lista, sin desconectar a nadie. */
export async function abrirATodas(abierto: boolean, clave: string): Promise<EstadoConexion> {
  const sesion = await sesionDeQuienHabilita({ clave, accion: "abrir_redes_a_todos" });
  if (!sesion.ok) return sesion;
  if (typeof abierto !== "boolean") return { ok: false, mensaje: "Datos inválidos." };

  const { error } = await createAdminClient().rpc("abrir_redes_a_todos", { p_actor_id: sesion.quien, p_abierto: abierto });
  if (error) return { ok: false, mensaje: traducirError(error, "abrirATodas") };

  revalidatePath("/admin/redes");
  return {
    ok: true,
    mensaje: abierto
      ? "Listo: cualquier tienda ya puede conectar sus redes."
      : "Listo: solo las tiendas de la lista pueden conectar sus redes. Las que ya estaban conectadas siguen igual.",
  };
}
