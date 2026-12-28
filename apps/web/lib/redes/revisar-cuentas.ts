import "server-only";

/**
 * La revisión de cada día de las cuentas que conectó cada tienda: que Meta siga mandando sus
 * mensajes, que su llave siga valiendo y que su número de WhatsApp siga funcionando con Meta.
 * Lo que se sabe queda anotado, y es lo que enseña «Mis redes». Un tropiezo de Meta no cambia
 * nada: esa cuenta queda pendiente y mañana se repite. También la del número que hoy no está
 * conectado con ella, porque puede volver solo; de ese se anota desde cuándo.
 *
 * La llave que Meta rechaza se tira al final, ya que se sabe cómo están las demás: si son muchas y
 * de varias tiendas, lo descompuesto no es de cada una, y no se tira ninguna (hayQueFrenar).
 *
 * De paso, lo que siga cifrado con una clave maestra anterior se vuelve a cifrar con la vigente.
 * A Sentry va un aviso por corrida, con cuántas y de qué red: ni de quién son ni textos de Meta.
 */
import * as Sentry from "@sentry/nextjs";
import { createAdminClient } from "@/lib/supabase/admin";
import { CODIGO_LLAVE_EN_DUDA } from "@/lib/whatsapp/presentacion";
import { REDES_CON_LLAVE, sePuedeCifrar } from "./cofre";
import { codigoDeLaBase, leerCanales, type CanalDeMeta } from "./conexiones";
import { idDeAppMeta, secretoAppMeta } from "./config";
import { llavesPorRevisar, type LlaveAbierta, type LlavePorRevisar, type Revisada } from "./llave-de-canal";
import { revisarAvisos } from "./prender-avisos";
import { antesDe, cumplido, fetchHasta } from "./topes";

/** Lo más que da la base de una vez. */
const MAXIMO = 200;
const A_LA_VEZ = 5;
/** Una o dos rechazadas pueden ser casualidad, aunque ese día no haya más. */
const RECHAZADAS_PARA_FRENAR = 3;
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

/** Lo que pasó con una cuenta. */
interface Hecha {
  /** Null: no se supo, y se queda como estaba. */
  quedo: Revisada | null;
  /** Hoy dejó de estar bien. La que ya estaba así no se cuenta otra vez. */
  seCayo: boolean;
  /** Ya no sirve la llave: solo está apuntado, y con esto se tira. Null: nada que tirar. */
  tirar: (() => Promise<boolean>) | null;
  /** Estaba bien y Meta ya no mandaba sus avisos: se volvieron a prender. */
  sePrendio: boolean;
  recifrada: boolean;
  /** Sigue cifrada con una clave maestra anterior. */
  porRecifrar: boolean;
  /** Por qué no se pudo, si no fue un tropiezo de Meta: su número, un código de la base, el nombre del error o `fuera_de_la_nube`. */
  sinRevisar: string | null;
  sinRecifrar: string | null;
}
const COMO_ESTABA: Hecha = {
  quedo: null, seCayo: false, tirar: null, sePrendio: false, recifrada: false, porRecifrar: false, sinRevisar: null, sinRecifrar: null,
};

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
}

export type Revision =
  | ({ ok: true } & Conteos)
  /** La base todavía no tiene las conexiones de cada tienda. */
  | { ok: true; omitido: "sin_migracion" }
  | ({ ok: false; error: "not_configured" } & Pick<Conteos, "pendientes">);

/** Puede lanzar: si no se pueden leer las llaves, no se sabe cómo está ninguna. */
export async function revisarCuentas(): Promise<Revision> {
  const [topeConMeta, tope] = [AbortSignal.timeout(TOPE_CON_META_MS), AbortSignal.timeout(TOPE_MS)];
  const admin = createAdminClient();
  if (!(await vencer(admin))) return { ok: true, omitido: "sin_migracion" };

  const todas = await antesDe(tope, llavesPorRevisar(MAXIMO));
  if (todas.length === 0) return { ok: true, ...contar(todas, new Map()) };

  const app = idDeAppMeta();
  const falta = !app ? "META_APP_ID" : !secretoAppMeta() ? "META_APP_SECRET" : !sePuedeCifrar() ? "REDES_LLAVE_MAESTRA" : null;
  if (!app || falta) {
    Sentry.captureMessage("No se puede revisar «Mis redes»: falta algo configurado", { level: "error", tags: { ...ACCION, falta } });
    return { ok: false, error: "not_configured", pendientes: todas.length };
  }

  const hechas = new Map<LlavePorRevisar, Hecha | null>();
  const cola = todas.values();
  const trabajar = async () => {
    for (const llave of cola) {
      if (topeConMeta.aborted) return;
      hechas.set(llave, await revisarUna(llave, admin, app, topeConMeta));
    }
  };
  // Cumplido el tope, se contesta con lo que haya.
  const frenada = await Promise.race([
    Promise.all(Array.from({ length: A_LA_VEZ }, trabajar)).then(() => tirarRechazadas(hechas)),
    cumplido(tope).then(() => false),
  ]);

  avisar(hechas, frenada);
  return { ok: true, ...contar(todas, hechas) };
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
async function revisarUna(llave: LlavePorRevisar, admin: Admin, app: string, tope: AbortSignal): Promise<Hecha | null> {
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
async function recifrar(llave: LlavePorRevisar): Promise<Partial<Hecha>> {
  try {
    return { recifrada: await llave.recifrar() };
  } catch (error) {
    return { porRecifrar: true, sinRecifrar: motivo(error) };
  }
}

/** Null, como en revisarUna: pasó mientras se le preguntaba a Meta. */
async function preguntar(llave: LlavePorRevisar, canal: CanalDeMeta, app: string, tope: AbortSignal): Promise<Partial<Hecha> | null> {
  try {
    const { porTirar, ...abierta } = sinTirarla(llave.abrir());
    const cliente = { ...abierta.cliente, fetch: fetchHasta(tope, fetch) };
    const revisada = await revisarAvisos({ ...abierta, cliente }, canal, llave.red, app);
    if (!revisada) return null;
    const { quedo, sePrendieron, raro } = revisada;
    const antes = canal.conexion;
    return {
      quedo, seCayo: quedo !== null && quedo !== "bien" && quedo !== antes, tirar: porTirar(), sePrendio: sePrendieron && antes === "bien", sinRevisar: raro,
    };
  } catch (error) {
    return { sinRevisar: motivo(error) };
  }
}

/**
 * La misma llave, sin que nada la tire mientras se revisa: que Meta la rechace, o que la cuenta ya sea
 * personal, solo se apunta. Ya apuntada no se le anota otra cosa: quedaría como comprobada hoy.
 */
function sinTirarla({ cliente, anotar, anotarEnLaNube }: LlaveAbierta): LlaveAbierta & { porTirar: () => Hecha["tirar"] } {
  let tirar: Hecha["tirar"] = null;
  const apuntar = (): void => { tirar = () => anotar("reconectar"); };
  return {
    anotarEnLaNube,
    cliente: { ...cliente, tienda: { ...cliente.tienda, rechazada: async () => { apuntar(); return CODIGO_LLAVE_EN_DUDA; } } },
    anotar: async (como) => {
      if (como === "reconectar") apuntar();
      return tirar === null && anotar(como);
    },
    porTirar: () => tirar,
  };
}

/**
 * Si parece que falla Meta, o la configuración de VICINO: rechazó tres llaves o más, y más de las que
 * aceptó. Se mira entre todas y también en cada red, porque puede fallar una sola. No si las tres son
 * de la misma tienda: ella le pudo quitar el permiso a VICINO en todas, y frenando nunca se tirarían.
 */
function hayQueFrenar(rechazadas: readonly LlavePorRevisar[], aceptadas: readonly LlavePorRevisar[]): boolean {
  const sonMuchas = (de: (llave: LlavePorRevisar) => boolean): boolean => {
    const suyas = rechazadas.filter(de);
    const tiendas = new Set(suyas.map(({ tienda }) => tienda));
    return suyas.length >= RECHAZADAS_PARA_FRENAR && tiendas.size > 1 && suyas.length > aceptadas.filter(de).length;
  };
  return sonMuchas(() => true) || REDES_CON_LLAVE.some((red) => sonMuchas((llave) => llave.red === red));
}

/** También la del número que hoy no está en su nube: Meta lo dijo con esa llave. */
const laAcepto = (hecha: Hecha | null): boolean => hecha !== null && (hecha.quedo !== null || hecha.sinRevisar === "fuera_de_la_nube");

/**
 * Tirar una llave obliga a su tienda a conectar otra vez, y no se puede deshacer. Por eso, cuando
 * hay que frenar no se tira ninguna, y mañana se vuelve a preguntar. Contesta si frenó.
 */
async function tirarRechazadas(hechas: Map<LlavePorRevisar, Hecha | null>): Promise<boolean> {
  const rechazadas = [...hechas].flatMap(([llave, hecha]) => (hecha?.tirar ? [{ llave, hecha, tirar: hecha.tirar }] : []));
  const aceptadas = [...hechas].flatMap(([llave, hecha]) => (laAcepto(hecha) ? [llave] : []));
  if (hayQueFrenar(rechazadas.map(({ llave }) => llave), aceptadas)) return true;
  const cola = rechazadas.values();
  await Promise.all(Array.from({ length: A_LA_VEZ }, async () => {
    for (const { llave, hecha, tirar } of cola) hechas.set(llave, { ...hecha, ...(await tirada(tirar)) });
  }));
  return false;
}

/** Nunca lanza. Si no se tiró, su tienda la soltó o conectó otra mientras tanto, o falló la base, que ya lo dijo quien anota. */
async function tirada(tirar: () => Promise<boolean>): Promise<Partial<Hecha>> {
  try {
    return (await tirar()) ? { quedo: "reconectar", seCayo: true } : {};
  } catch (error) {
    return { sinRevisar: motivo(error) };
  }
}

/** Nunca el texto del error: puede traer lo que se estaba guardando. */
const motivo = (error: unknown): string => codigoDeLaBase(error) ?? (error instanceof Error ? error.name : "desconocido");

function contar(todas: readonly LlavePorRevisar[], hechas: ReadonlyMap<LlavePorRevisar, Hecha | null>): Conteos {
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
    pendientes: todas.length - soltadas - revisadas,
  };
}

/** Cuántas veces sale cada uno, sin los null. */
const agrupar = (nombres: ReadonlyArray<string | null>): Record<string, number> =>
  nombres.reduce<Record<string, number>>((grupos, nombre) => (nombre === null ? grupos : { ...grupos, [nombre]: (grupos[nombre] ?? 0) + 1 }), {});

/** Con qué título va y en qué problema de Sentry cae. */
function deQueSeAvisa(frenada: boolean, seCayeron: boolean): { titulo: string; level: "error" | "warning"; problema: string[] } {
  // Sentry avisa cuando se abre un problema: cada día con caídas abre el suyo. Lo que no se pudo
  // revisar suele ser lo mismo todos los días, y va siempre al mismo.
  const hoy = new Date().toISOString().slice(0, 10);
  if (frenada) return { titulo: "Meta rechazó muchas llaves de «Mis redes» a la vez: no se tiró ninguna", level: "error", problema: ["freno", hoy] };
  if (seCayeron) return { titulo: "Se cayeron cuentas de «Mis redes»", level: "warning", problema: [hoy] };
  return { titulo: "La revisión de «Mis redes» no pudo con todas las cuentas", level: "warning", problema: ["no_pudo"] };
}

/** Un solo aviso con todo, y ninguno si nadie tiene nada que hacer. */
function avisar(hechas: ReadonlyMap<LlavePorRevisar, Hecha | null>, frenada: boolean): void {
  const suyas = [...hechas].flatMap(([{ red }, hecha]) => (hecha ? [{ red, ...hecha }] : []));
  const extra = {
    /** Rechazadas por Meta, que se quedaron como estaban. */
    sinTirar: agrupar(suyas.map(({ red, tirar }) => (frenada && tirar ? red : null))),
    caidas: agrupar(suyas.map(({ red, seCayo }) => (seCayo ? red : null))),
    quedaron: agrupar(suyas.map(({ quedo, seCayo }) => (seCayo ? quedo : null))),
    prendidas: agrupar(suyas.map(({ red, sePrendio }) => (sePrendio ? red : null))),
    sinRevisar: agrupar(suyas.map(({ sinRevisar }) => sinRevisar)),
    sinRecifrar: agrupar(suyas.map(({ sinRecifrar }) => sinRecifrar)),
  };
  const alguna = (grupos: Record<string, number>): boolean => Object.keys(grupos).length > 0;
  if (!Object.values(extra).some(alguna)) return;
  const { titulo, level, problema } = deQueSeAvisa(frenada, alguna(extra.caidas) || alguna(extra.prendidas));
  Sentry.captureMessage(titulo, { level, tags: ACCION, fingerprint: [ACCION.action, ...problema], extra });
}
