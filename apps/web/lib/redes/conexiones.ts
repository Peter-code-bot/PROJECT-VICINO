import "server-only";

/**
 * Las cuentas que una tienda ya tiene conectadas, como las enseña «Mis redes». Salen de
 * canales_meta, que su dueño puede leer entera porque no guarda nada secreto. WhatsApp
 * tiene su propia tabla y todavía no se lee.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { SIN_CONEXIONES, type ConexionDeRed, type EstadoDeConexion, type PermisoDeRed } from "./estados-de-conexion";
import { redDe } from "./presentacion";

export type CanalDeMeta = Database["public"]["Tables"]["canales_meta"]["Row"];

/** Con la sesión de la tienda. El filtro hace falta: un administrador puede leer las de todos. */
export async function leerCanales(conSuSesion: SupabaseClient<Database>, tienda: string): Promise<CanalDeMeta[]> {
  // Con «*» y no por nombre: `origen` y `conexion` llegan con la migración 20261228000000.
  const { data } = await conSuSesion.from("canales_meta").select("*").eq("negocio_id", tienda).throwOnError();
  return data;
}

const TODOS: readonly PermisoDeRed[] = ["ver_cuenta", "mensajes"];

/** Lo que guarda la base en `conexion`, y los permisos que siguen valiendo. */
const ESTADOS: Record<string, { estado: EstadoDeConexion; permisos: readonly PermisoDeRed[] }> = {
  conectando: { estado: "conectando", permisos: TODOS },
  bien: { estado: "conectado", permisos: TODOS },
  falta_permiso: { estado: "falta_permiso", permisos: ["ver_cuenta"] },
  mensajes_apagados: { estado: "mensajes_apagados", permisos: TODOS },
  reconectar: { estado: "reconectar", permisos: [] },
  desconectada: { estado: "desconectado", permisos: [] },
};

export function conexionDe({ plataforma, nombre_mostrado: cuenta, estado: delEquipo, conexion }: CanalDeMeta): ConexionDeRed {
  // Antes de esa migración todas eran del equipo, y estaban bien.
  const { estado, permisos } = ESTADOS[conexion ?? "bien"] ?? { estado: "conectando", permisos: TODOS };
  const enPausa = delEquipo === "pausado" && estado !== "desconectado";
  return { red: redDe(plataforma), estado: enPausa ? "en_pausa" : estado, cuenta, permisos };
}

/** Las tres redes, en su orden: con su cuenta la que la tiene. */
export function conexionesDe(canales: readonly CanalDeMeta[]): ConexionDeRed[] {
  const suyas = canales.map(conexionDe);
  return SIN_CONEXIONES.map((sinConectar) => suyas.find(({ red }) => red === sinConectar.red) ?? sinConectar);
}
