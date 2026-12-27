import "server-only";

/**
 * La revisión de cada día de las cuentas de Instagram y Messenger que conectó el equipo en
 * /admin/redes: que Meta siga mandando sus mensajes. Llegan por la página de cada negocio y se
 * piden con el token de VICINO, no con una llave de la tienda. Si Meta deja de mandarlos no falla
 * nada: la bandeja solo se queda quieta.
 *
 * Solo avisa; se arregla conectando la página otra vez desde el panel. Los números de WhatsApp
 * que conectó el equipo los vigila /api/cron/whatsapp-latido.
 */
import * as Sentry from "@sentry/nextjs";
import { createAdminClient } from "@/lib/supabase/admin";
import type { ClienteGraph } from "@/lib/whatsapp/graph";
import { BANDEJA_META_ACTIVA } from "./bandera";
import { esDelEquipo } from "./conexiones";
import { configuracionMeta, idDeAppMeta } from "./config";
import { clienteDePagina, estanSusAvisos, type FalloDeMeta } from "./graph";
import { motivoDeMeta } from "./presentacion";
import { fetchHasta } from "./topes";

const A_LA_VEZ = 5;
const ESPERA_MS = 4_000;
/** Corre a la vez que la de las tiendas (revisar-cuentas.ts), y acaba antes que ella. */
const TOPE_MS = 30_000;

const ACCION = { action: "cron_redes_revision" };

/** Solo cuentas: es lo que contesta la ruta. */
export interface DelEquipo {
  /** Páginas a las que Meta sigue mandando sus mensajes. */
  reciben: number;
  /** De estas se avisó a Sentry. */
  conProblema: number;
  /** Hoy no se supo, y mañana se repite. */
  pendientes: number;
}

const RECIBE = "recibe";
const SIN_SABER = "sin_saber";

/** Lo que se pasa solo: Meta no contestó o falló por dentro, o vamos muy rápido. */
const esTropiezo = ({ codigo, status }: FalloDeMeta): boolean =>
  (status !== undefined && (status === 0 || status >= 500)) || ["ritmo", "temporal"].includes(motivoDeMeta(codigo));

/** `recibe`, `sin_saber`, `sin_avisos` o el número con que Meta no dejó verla. Nunca su texto. */
async function comoVa(cliente: ClienteGraph, pagina: string, app: string): Promise<string> {
  const suya = await clienteDePagina(cliente, pagina);
  const avisos = suya.ok ? await estanSusAvisos(suya.cliente, pagina, app) : suya;
  if (avisos.ok) return avisos.todos ? RECIBE : "sin_avisos";
  return esTropiezo(avisos) ? SIN_SABER : String(avisos.codigo ?? "sin_codigo");
}

/** El Messenger y el Instagram de un negocio comparten página. Una en pausa cuenta: sigue recibiendo. */
async function susPaginas(tope: AbortSignal): Promise<string[]> {
  // Con «*» y no por nombre, como en leerCanales.
  const { data } = await createAdminClient().from("canales_meta").select("*").abortSignal(tope).throwOnError();
  return [...new Set(data.filter((canal) => esDelEquipo(canal) && canal.conexion !== "desconectada").map(({ pagina_id }) => pagina_id))];
}

async function preguntarPorCada(paginas: readonly string[], cliente: ClienteGraph, app: string): Promise<Map<string, string>> {
  const como = new Map<string, string>();
  const cola = paginas.values();
  await Promise.all(Array.from({ length: A_LA_VEZ }, async () => {
    for (const pagina of cola) como.set(pagina, await comoVa(cliente, pagina, app));
  }));
  return como;
}

/**
 * Mientras sea lo mismo va al mismo problema: Sentry avisa el primer día y no todos. De nivel «error»,
 * porque «warning» no pasa por la regla de alerta, y esto no lo ve nadie más: la tienda no lo sabe.
 */
const problema = (...cual: string[]): { level: "error"; fingerprint: string[] } => ({ level: "error", fingerprint: [ACCION.action, "del_equipo", ...cual] });

async function revisar(): Promise<DelEquipo | null> {
  const tope = AbortSignal.timeout(TOPE_MS);
  const paginas = await susPaginas(tope);
  if (paginas.length === 0) return null;

  const [config, app] = [configuracionMeta(), idDeAppMeta()];
  if (!config || !app) {
    const falta = config ? "META_APP_ID" : "META_ACCESS_TOKEN";
    Sentry.captureMessage("No se pueden revisar las cuentas que conectó el equipo: falta algo configurado", {
      ...problema(falta), tags: { ...ACCION, falta },
    });
    return { reciben: 0, conProblema: 0, pendientes: paginas.length };
  }

  const como = await preguntarPorCada(paginas, { ...config, timeoutMs: ESPERA_MS, fetch: fetchHasta(tope, fetch) }, app);
  const malas = [...como].filter(([, va]) => va !== RECIBE && va !== SIN_SABER).sort(([una], [otra]) => una.localeCompare(otra));
  if (malas.length > 0) {
    Sentry.captureMessage("Meta ya no manda los mensajes de una cuenta que conectó el equipo, o no deja comprobarlo", {
      ...problema(...malas.map(([pagina]) => pagina)), tags: ACCION, extra: { paginas: Object.fromEntries(malas) },
    });
  }
  const reciben = [...como.values()].filter((va) => va === RECIBE).length;
  return { reciben, conProblema: malas.length, pendientes: paginas.length - reciben - malas.length };
}

/** Nunca lanza: lo que le pase no detiene la revisión de las tiendas. Null: no hay ninguna, o no se supo. */
export async function revisarLasDelEquipo(): Promise<DelEquipo | null> {
  if (!BANDEJA_META_ACTIVA) return null;
  try {
    return await revisar();
  } catch (error) {
    Sentry.captureException(error, { tags: { ...ACCION, paso: "del_equipo" } });
    return null;
  }
}
