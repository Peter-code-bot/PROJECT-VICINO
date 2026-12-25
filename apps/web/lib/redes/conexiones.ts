import "server-only";

/**
 * Las cuentas que una tienda ya tiene conectadas, como las enseña «Mis redes». Salen de
 * canales_meta y, su WhatsApp, de canales_whatsapp. Su dueño las puede leer enteras porque
 * no guardan nada secreto.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";
import type { Database } from "@/types/database.types";
import { BANDEJA_META_ACTIVA } from "./bandera";
import { CONECTAR_REDES_ACTIVO } from "./bandera-conectar";
import { SIN_CONEXIONES, type ConexionDeRed, type EstadoDeConexion, type PermisoDeRed, type RedConectable } from "./estados-de-conexion";
import { redDe } from "./presentacion";
import { fechaLarga } from "./paginas-del-viaje";

type Tablas = Database["public"]["Tables"];

/** Lo que se usa de una cuenta conectada, sea de la red que sea. */
export type CanalDeMeta = Pick<
  Tablas["canales_meta"]["Row"],
  "id" | "plataforma" | "cuenta_id" | "pagina_id" | "nombre_mostrado" | "estado" | "origen" | "conexion"
> & Partial<Pick<Tablas["canales_meta"]["Row"], "conexion_at">>;

/**
 * Un número, con los nombres de las otras dos. En `pagina_id` va su cuenta de WhatsApp: por
 * ella llegan sus avisos, como los de un Messenger por su página, y puede tener más números.
 */
export const comoLasOtras = (numero: Tablas["canales_whatsapp"]["Row"]): CanalDeMeta => ({
  id: numero.id,
  plataforma: "whatsapp",
  cuenta_id: numero.phone_number_id,
  pagina_id: numero.waba_id,
  nombre_mostrado: numero.numero_mostrado,
  estado: numero.estado,
  origen: numero.origen,
  conexion: numero.conexion,
  conexion_at: numero.conexion_at,
});

/** Con la sesión de la tienda. El filtro hace falta: un administrador puede leer las de todos. */
export async function leerCanales(conSuSesion: SupabaseClient<Database>, tienda: string): Promise<CanalDeMeta[]> {
  // Con «*» y no por nombre: `origen` y `conexion` llegan con la migración 20261228000000.
  const [{ data: deMeta }, { data: numeros }] = await Promise.all([
    conSuSesion.from("canales_meta").select("*").eq("negocio_id", tienda).throwOnError(),
    conSuSesion.from("canales_whatsapp").select("*").eq("negocio_id", tienda).throwOnError(),
  ]);
  return [...deMeta, ...numeros.map(comoLasOtras)];
}

export const redDelCanal = (plataforma: string): RedConectable => (plataforma === "whatsapp" ? plataforma : redDe(plataforma));

/** Quién la conectó. Sin `origen` es la base de antes de esa migración, donde todas eran del equipo. */
export const esDelEquipo = ({ origen }: { origen?: string | null }): boolean => (origen ?? "equipo") === "equipo";

/** El código con que contestó la base. Null: no contestó; un corte por tiempo trae un número, que es del navegador. */
export function codigoDeLaBase(error: unknown): string | null {
  const codigo = (error as { code?: unknown } | null)?.code;
  return typeof codigo === "string" && codigo !== "" ? codigo : null;
}

/** Lo que contesta PostgREST de una tabla que no existe. */
export const SIN_TABLA = "PGRST205";

/**
 * Si esta tienda conectó alguna por su cuenta, aunque ya la haya soltado: con eso sigue
 * entrando a «Mis redes» cuando ya no se puede conectar.
 */
export async function conectoAlguna(conSuSesion: SupabaseClient<Database>, tienda: string): Promise<boolean> {
  try {
    return (await leerCanales(conSuSesion, tienda)).some((canal) => !esDelEquipo(canal));
  } catch (error) {
    if (codigoDeLaBase(error) === SIN_TABLA) return false;
    throw error;
  }
}

/**
 * Si Configuración le enseña la entrada: a quien vende, con la bandera; y a quien ya conectó
 * alguna por su cuenta, también sin ella. Un error al leer solo la esconde: la pantalla vuelve
 * a comprobarlo. Apagadas esta bandera y las de las bandejas no se consulta: las tablas pueden
 * no existir todavía.
 */
export async function veMisRedes(conSuSesion: SupabaseClient<Database>, persona: string): Promise<boolean> {
  if (CONECTAR_REDES_ACTIVO) {
    const { data: perfil } = await conSuSesion.from("profiles").select("es_vendedor").eq("id", persona).maybeSingle();
    if (perfil?.es_vendedor === true) return true;
  }
  if (!CONECTAR_REDES_ACTIVO && !BANDEJA_META_ACTIVA && !BANDEJA_WHATSAPP_ACTIVA) return false;
  return conectoAlguna(conSuSesion, persona).catch(() => false);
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

function comoEsta({ plataforma, nombre_mostrado: cuenta, estado: delEquipo, conexion }: CanalDeMeta): ConexionDeRed {
  // Antes de esa migración todas eran del equipo, y estaban bien.
  const { estado, permisos } = ESTADOS[conexion ?? "bien"] ?? { estado: "conectando", permisos: TODOS };
  const enPausa = delEquipo === "pausado" && estado !== "desconectado";
  return { red: redDelCanal(plataforma), estado: enPausa ? "en_pausa" : estado, cuenta, permisos };
}

/**
 * Una cuenta desconectada se borra a los 30 días, en la limpieza de las 3 de la mañana
 * (20261229000400). Con esas 4 horas de menos no se promete un día que ya no estaría.
 */
const SIGUEN_MS = (30 * 24 - 4) * 60 * 60 * 1000;

export function conexionDe(canal: CanalDeMeta): ConexionDeRed {
  const conexion = comoEsta(canal);
  // Las del equipo no se borran solas.
  if (conexion.estado !== "desconectado" || !canal.conexion_at || esDelEquipo(canal)) return conexion;
  return { ...conexion, siguenHasta: fechaLarga(new Date(Date.parse(canal.conexion_at) + SIGUEN_MS).toISOString()) };
}

/** Las tres redes, en su orden: con su cuenta la que la tiene. */
export function conexionesDe(canales: readonly CanalDeMeta[]): ConexionDeRed[] {
  const suyas = canales.map(conexionDe);
  return SIN_CONEXIONES.map((sinConectar) => suyas.find(({ red }) => red === sinConectar.red) ?? sinConectar);
}
