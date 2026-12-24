import "server-only";

/**
 * La revisión de cada día de las cuentas que conectó cada tienda: que Meta siga mandando sus
 * mensajes y que su llave siga valiendo. Lo que se sabe queda anotado, y es lo que enseña «Mis
 * redes». Un tropiezo de Meta no cambia nada: esa cuenta queda pendiente y mañana se repite.
 *
 * De paso, lo que siga cifrado con una clave maestra anterior se vuelve a cifrar con la vigente.
 * A Sentry va un aviso por corrida, con cuántas y de qué red: ni de quién son ni textos de Meta.
 */
import * as Sentry from "@sentry/nextjs";
import { createAdminClient } from "@/lib/supabase/admin";
import { sePuedeCifrar } from "./cofre";
import { codigoDeLaBase, leerCanales, type CanalDeMeta } from "./conexiones";
import { idDeAppMeta, secretoAppMeta } from "./config";
import { llavesPorRevisar, type LlavePorRevisar, type Revisada } from "./llave-de-canal";
import { revisarAvisos } from "./prender-avisos";
import type { Red } from "./presentacion";
import { antesDe, cumplido, fetchHasta } from "./topes";

/** Lo más que da la base de una vez. */
const MAXIMO = 200;
const A_LA_VEZ = 5;
/**
 * Desde que empieza la revisión. Al primero ya no se empieza ninguna más y se deja de esperar a
 * Meta; al segundo se contesta con lo que haya, aunque la base siga sin contestar. La ruta dura más.
 */
const TOPE_CON_META_MS = 40_000;
const TOPE_MS = 50_000;
/** Vencer lo que nadie terminó es un respaldo: la base ya lo hace sola. */
const TOPE_PARA_VENCER_MS = 5_000;

const ACCION = { action: "cron_redes_revision" };
/** Lo que contesta PostgREST de una función que no existe. */
const SIN_FUNCION = "PGRST202";

type Admin = ReturnType<typeof createAdminClient>;
type LlaveDeMeta = LlavePorRevisar & { red: Red };

/** Lo que pasó con una cuenta. */
interface Hecha {
  /** Null: no se supo, y se queda como estaba. */
  quedo: Revisada | null;
  /** Hoy dejó de estar bien. La que ya estaba así no se cuenta otra vez. */
  seCayo: boolean;
  /** Estaba bien y Meta ya no mandaba sus avisos: se volvieron a prender. */
  sePrendio: boolean;
  recifrada: boolean;
  /** Sigue cifrada con una clave maestra anterior. */
  porRecifrar: boolean;
  /** Por qué no se pudo, si no fue un tropiezo de Meta: un número, un código de la base o el nombre del error. */
  sinRevisar: string | null;
  sinRecifrar: string | null;
}
const COMO_ESTABA: Hecha = { quedo: null, seCayo: false, sePrendio: false, recifrada: false, porRecifrar: false, sinRevisar: null, sinRecifrar: null };

/** Solo cuentas: es lo que contesta la ruta. */
interface Conteos {
  revisadas: number;
  caidas: number;
  prendidas: number;
  recifradas: number;
  /** De las que tocaban hoy, las que siguen con una clave maestra anterior. */
  porRecifrar: number;
  /** Se quedaron como estaban y mañana vuelven a tocar. */
  pendientes: number;
  /** Todavía no se sabe revisar un WhatsApp. */
  whatsapp: number;
}

export type Revision =
  | ({ ok: true } & Conteos)
  /** La base todavía no tiene las conexiones de cada tienda. */
  | { ok: true; omitido: "sin_migracion" }
  | ({ ok: false; error: "not_configured" } & Pick<Conteos, "pendientes" | "whatsapp">);

/** Puede lanzar: si no se pueden leer las llaves, no se sabe cómo está ninguna. */
export async function revisarCuentas(): Promise<Revision> {
  const [topeConMeta, tope] = [AbortSignal.timeout(TOPE_CON_META_MS), AbortSignal.timeout(TOPE_MS)];
  const admin = createAdminClient();
  if (!(await vencer(admin))) return { ok: true, omitido: "sin_migracion" };

  const todas = await antesDe(tope, llavesPorRevisar(MAXIMO));
  const deMeta = todas.filter((llave): llave is LlaveDeMeta => llave.red !== "whatsapp");
  if (todas.length === 0) return { ok: true, ...contar(todas, deMeta, new Map()) };

  const app = idDeAppMeta();
  const falta = !app ? "META_APP_ID" : !secretoAppMeta() ? "META_APP_SECRET" : !sePuedeCifrar() ? "REDES_LLAVE_MAESTRA" : null;
  if (!app || falta) {
    Sentry.captureMessage("No se puede revisar «Mis redes»: falta algo configurado", { level: "error", tags: { ...ACCION, falta } });
    return { ok: false, error: "not_configured", pendientes: deMeta.length, whatsapp: todas.length - deMeta.length };
  }

  const hechas = new Map<LlaveDeMeta, Hecha | null>();
  const cola = deMeta.values();
  const trabajar = async () => {
    for (const llave of cola) {
      if (topeConMeta.aborted) return;
      hechas.set(llave, await revisarUna(llave, admin, app, topeConMeta));
    }
  };
  // Cumplido el tope, se contesta con lo que haya.
  await Promise.race([Promise.all(Array.from({ length: A_LA_VEZ }, trabajar)), cumplido(tope)]);

  avisar(hechas);
  return { ok: true, ...contar(todas, deMeta, hechas) };
}

/** Tira las llaves que nadie confirmó a tiempo. No: esta base todavía no tiene esa función. */
async function vencer(admin: Admin): Promise<boolean> {
  try {
    const { error } = await antesDe(AbortSignal.timeout(TOPE_PARA_VENCER_MS), admin.rpc("vencer_conexiones_de_red"));
    if (error) throw error;
  } catch (error) {
    if (codigoDeLaBase(error) === SIN_FUNCION) return false;
    Sentry.captureException(error, { tags: { ...ACCION, paso: "vencer" } });
  }
  return true;
}

/** Nunca lanza. Null: desde que se pidió la lista su tienda la soltó, o se dio de baja. */
async function revisarUna(llave: LlaveDeMeta, admin: Admin, app: string, tope: AbortSignal): Promise<Hecha | null> {
  let canal: CanalDeMeta | undefined;
  try {
    canal = (await leerCanales(admin, llave.tienda)).find(({ id }) => id === llave.cuenta);
  } catch (error) {
    return { ...COMO_ESTABA, porRecifrar: llave.conLaAnterior(), sinRevisar: motivo(error) };
  }
  if (!canal || canal.conexion === "desconectada") return null;
  const clave = llave.conLaAnterior() ? await recifrar(llave) : {};
  const como = await preguntar(llave, canal, app, tope);
  return como && { ...COMO_ESTABA, ...clave, ...como };
}

/** Va antes de hablar con Meta y no depende de lo que conteste. */
async function recifrar(llave: LlaveDeMeta): Promise<Partial<Hecha>> {
  try {
    return { recifrada: await llave.recifrar() };
  } catch (error) {
    return { porRecifrar: true, sinRecifrar: motivo(error) };
  }
}

/** Null, como en revisarUna: pasó mientras se le preguntaba a Meta. */
async function preguntar(llave: LlaveDeMeta, canal: CanalDeMeta, app: string, tope: AbortSignal): Promise<Partial<Hecha> | null> {
  try {
    const { cliente, anotar } = llave.abrir();
    const conTope = { ...cliente, fetch: fetchHasta(tope, fetch) };
    const revisada = await revisarAvisos({ cliente: conTope, anotar }, canal, llave.red, app);
    if (!revisada) return null;
    const { quedo, sePrendieron, raro } = revisada;
    const antes = canal.conexion;
    return { quedo, seCayo: quedo !== null && quedo !== "bien" && quedo !== antes, sePrendio: sePrendieron && antes === "bien", sinRevisar: raro };
  } catch (error) {
    return { sinRevisar: motivo(error) };
  }
}

/** Nunca el texto del error: puede traer lo que se estaba guardando. */
const motivo = (error: unknown): string => codigoDeLaBase(error) ?? (error instanceof Error ? error.name : "desconocido");

function contar(todas: readonly LlavePorRevisar[], deMeta: readonly LlaveDeMeta[], hechas: ReadonlyMap<LlavePorRevisar, Hecha | null>): Conteos {
  const suyas = [...hechas.values()];
  const cuantas = (son: (hecha: Hecha) => boolean): number => suyas.filter((hecha) => hecha !== null && son(hecha)).length;
  const revisadas = cuantas(({ quedo }) => quedo !== null);
  const soltadas = suyas.filter((hecha) => hecha === null).length;
  const sinTocar = todas.filter((llave) => !hechas.has(llave));
  return {
    revisadas,
    caidas: cuantas(({ seCayo }) => seCayo),
    prendidas: cuantas(({ sePrendio }) => sePrendio),
    recifradas: cuantas(({ recifrada }) => recifrada),
    porRecifrar: cuantas(({ porRecifrar }) => porRecifrar) + sinTocar.filter((llave) => llave.conLaAnterior()).length,
    pendientes: deMeta.length - soltadas - revisadas,
    whatsapp: todas.length - deMeta.length,
  };
}

/** Cuántas veces sale cada uno, sin los null. */
const agrupar = (nombres: ReadonlyArray<string | null>): Record<string, number> =>
  nombres.reduce<Record<string, number>>((grupos, nombre) => (nombre === null ? grupos : { ...grupos, [nombre]: (grupos[nombre] ?? 0) + 1 }), {});

/** Un solo aviso con todo, y ninguno si nadie tiene nada que hacer. */
function avisar(hechas: ReadonlyMap<LlaveDeMeta, Hecha | null>): void {
  const suyas = [...hechas].flatMap(([{ red }, hecha]) => (hecha ? [{ red, ...hecha }] : []));
  const extra = {
    caidas: agrupar(suyas.map(({ red, seCayo }) => (seCayo ? red : null))),
    quedaron: agrupar(suyas.map(({ quedo, seCayo }) => (seCayo ? quedo : null))),
    prendidas: agrupar(suyas.map(({ red, sePrendio }) => (sePrendio ? red : null))),
    sinRevisar: agrupar(suyas.map(({ sinRevisar }) => sinRevisar)),
    sinRecifrar: agrupar(suyas.map(({ sinRecifrar }) => sinRecifrar)),
  };
  const alguna = (grupos: Record<string, number>): boolean => Object.keys(grupos).length > 0;
  if (!Object.values(extra).some(alguna)) return;
  // Sentry avisa cuando se abre un problema: cada día con caídas abre el suyo. Lo que no se pudo
  // revisar suele ser lo mismo todos los días, y va siempre al mismo.
  const seCayeron = alguna(extra.caidas) || alguna(extra.prendidas);
  Sentry.captureMessage(seCayeron ? "Se cayeron cuentas de «Mis redes»" : "La revisión de «Mis redes» no pudo con todas las cuentas", {
    level: "warning",
    tags: ACCION,
    fingerprint: [ACCION.action, seCayeron ? new Date().toISOString().slice(0, 10) : "no_pudo"],
    extra,
  });
}
