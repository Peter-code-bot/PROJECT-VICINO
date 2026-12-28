import "server-only";

/**
 * Las cuentas que una tienda ya tiene conectadas, como las enseña «Mis redes». Salen de
 * canales_meta y, su WhatsApp, de canales_whatsapp. Su dueño las puede leer enteras porque
 * no guardan nada secreto.
 */
import * as Sentry from "@sentry/nextjs";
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
> &
  Partial<Pick<Tablas["canales_meta"]["Row"], "conexion_at">> &
  /** Solo un WhatsApp las tiene, y no vienen en la base de antes de 20261231000600. */
  Partial<Pick<Tablas["canales_whatsapp"]["Row"], "fuera_de_la_nube_desde" | "fuera_de_la_nube_hasta">> & {
    /** Si la base ya sabe borrarla. Lo pone leerLasSuyas. */
    seBorra?: boolean;
  };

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
  fuera_de_la_nube_desde: numero.fuera_de_la_nube_desde,
  fuera_de_la_nube_hasta: numero.fuera_de_la_nube_hasta,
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
/** Y Postgres, de una columna. */
const SIN_COLUMNA = "42703";

/** Si la base ya borra: se pregunta por una columna de 20261231001100, que entra completa o no entra. */
async function laBaseBorra(conSuSesion: SupabaseClient<Database>): Promise<boolean> {
  try {
    await conSuSesion.from("conversaciones_meta").select("borrada_hasta").limit(1).throwOnError();
    return true;
  } catch (error) {
    if (codigoDeLaBase(error) === SIN_COLUMNA) return false;
    throw error;
  }
}

/**
 * Las de «Mis redes»: además de cómo están, si la base ya las sabe borrar. Con la de antes todo
 * sigue igual: no se ofrece «Quitar y borrar», ni se dice que una desconectada se borra sola.
 */
export async function leerLasSuyas(conSuSesion: SupabaseClient<Database>, tienda: string): Promise<CanalDeMeta[]> {
  const canales = await leerCanales(conSuSesion, tienda);
  if (canales.every(esDelEquipo)) return canales;
  const seBorra = await laBaseBorra(conSuSesion);
  return canales.map((canal) => ({ ...canal, seBorra }));
}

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
 * Si quien tiene esta sesión puede conectar una red: vende y está entre las tiendas que el equipo
 * habilitó en /admin/redes. Lo dice la base, que es también quien lo exige al empezar. Si no
 * contesta es que no, y el equipo se entera: no se le ofrece a nadie un botón que le diría que no.
 */
export async function puedeConectar(conSuSesion: SupabaseClient<Database>): Promise<boolean> {
  if (!CONECTAR_REDES_ACTIVO) return false;
  const { data, error } = await conSuSesion.rpc("puedo_conectar_redes");
  if (error) Sentry.captureException(error, { tags: { action: "puedeConectar" } });
  return data === true;
}

/**
 * Si Configuración le enseña la entrada: a quien puede conectar, y a quien ya conectó alguna por
 * su cuenta, también sin la bandera. Un error al leer solo la esconde, y el equipo se entera.
 * Apagadas esta bandera y las de las bandejas no se consulta: las tablas pueden no existir todavía.
 */
export async function veMisRedes(conSuSesion: SupabaseClient<Database>, persona: string): Promise<boolean> {
  if (await puedeConectar(conSuSesion)) return true;
  if (!CONECTAR_REDES_ACTIVO && !BANDEJA_META_ACTIVA && !BANDEJA_WHATSAPP_ACTIVA) return false;
  return conectoAlguna(conSuSesion, persona).catch((error: unknown) => {
    Sentry.captureException(error, { tags: { action: "veMisRedes" } });
    return false;
  });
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

/**
 * Meta tiene que decir dos días que ya no tiene un número: al cambiar de teléfono sale de su nube y puede volver solo ese
 * mismo día. Se cuenta de la primera a la última vez que lo dijo, y no hasta hoy: si al otro día no contestó, no se sabe.
 * Con 20 horas basta, porque la revisión de cada día no sale siempre a la misma hora.
 */
const OTRO_DIA_MS = 20 * 60 * 60 * 1000;
const yaNoEstaConMeta = ({ fuera_de_la_nube_desde: desde, fuera_de_la_nube_hasta: hasta }: CanalDeMeta): boolean =>
  typeof desde === "string" && typeof hasta === "string" && Date.parse(hasta) - Date.parse(desde) >= OTRO_DIA_MS;

function comoEsta(canal: CanalDeMeta): ConexionDeRed {
  const { plataforma, nombre_mostrado: cuenta, estado: delEquipo, conexion } = canal;
  // Antes de esa migración todas eran del equipo, y estaban bien.
  const guardada = conexion ?? "bien";
  const { estado, permisos } = guardada === "bien" && yaNoEstaConMeta(canal)
    ? { estado: "sin_meta" as const, permisos: TODOS }
    : ESTADOS[guardada] ?? { estado: "conectando" as const, permisos: TODOS };
  const enPausa = delEquipo === "pausado" && estado !== "desconectado";
  return { red: redDelCanal(plataforma), estado: enPausa ? "en_pausa" : estado, cuenta, permisos };
}

/**
 * Una cuenta desconectada se borra a los 30 días, en la limpieza de las 3 de la mañana
 * (20261231001100). Con esas 4 horas de menos no se promete un día que ya no estaría.
 */
const SIGUEN_MS = (30 * 24 - 4) * 60 * 60 * 1000;
/** Sin fecha, esa limpieza ya se llevó sus conversaciones: la cuenta sigue ahí porque está en pausa. */
const siguenHasta = (desde: string | null | undefined): string | null =>
  desde ? fechaLarga(new Date(Date.parse(desde) + SIGUEN_MS).toISOString()) : null;

export function conexionDe(canal: CanalDeMeta): ConexionDeRed {
  const conexion = comoEsta(canal);
  // Las del equipo no las quita su tienda, ni se borran solas.
  if (!canal.seBorra || esDelEquipo(canal)) return conexion;
  return {
    ...conexion,
    seBorra: true,
    // En pausa, la base le diría que no: quitarla y volver a conectarla le quitaría la pausa.
    ...(canal.estado === "pausado" ? {} : { paraQuitar: canal.id }),
    ...(conexion.estado === "desconectado" ? { siguenHasta: siguenHasta(canal.conexion_at) } : {}),
  };
}

/** Las tres redes, en su orden: con su cuenta la que la tiene. */
export function conexionesDe(canales: readonly CanalDeMeta[]): ConexionDeRed[] {
  const suyas = canales.map(conexionDe);
  return SIN_CONEXIONES.map((sinConectar) => suyas.find(({ red }) => red === sinConectar.red) ?? sinConectar);
}
