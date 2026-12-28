import "server-only";

/**
 * El último paso de una conexión: que Meta empiece a mandar los mensajes de esa cuenta.
 * Con la llave de la tienda se prenden sus avisos, se comprueba y se anota cómo está.
 * Corre al confirmar y cada vez que la persona toca «Reintentar» o «Comprobar de nuevo»:
 * repetirlo no cambia lo que ya estaba. Y una vez al día se revisa que sigan prendidos
 * (revisarAvisos, que llama lib/redes/revisar-cuentas.ts).
 */
import * as Sentry from "@sentry/nextjs";
import type { ClienteDeTienda } from "@/lib/whatsapp/graph";
import { CODIGO_CUENTA_PERSONAL, CODIGO_HAY_QUE_RECONECTAR, CODIGO_LLAVE_EN_DUDA, CODIGO_MENSAJES_APAGADOS } from "@/lib/whatsapp/presentacion";
import { apagarSiYaNoEsDeNadie } from "./apagar-avisos";
import { esDeLaLlave, motivoDeMeta, sePasaSolo, type MotivoDeMeta } from "./clasificar";
import type { CanalDeMeta } from "./conexiones";
import { idDeAppMeta } from "./config";
import type { RedConectable } from "./estados-de-conexion";
import {
  clienteDePagina, dejaLeerSusMensajes, estanSusAvisos, estanSusAvisosDeWhatsApp, sigueEnLaNube, suscribirInstagram, suscribirPagina,
  suscribirWhatsApp, type FalloDeMeta,
} from "./graph";
import { llaveDeCanal, type LlaveAbierta, type Revisada } from "./llave-de-canal";

type Cuenta = Pick<CanalDeMeta, "id" | "cuenta_id" | "pagina_id">;

/**
 * Cómo quedó la cuenta, ya anotado. `sin_respuesta` (de Meta) y `fallo` (nuestro) son que
 * no se supo: la cuenta se queda como estaba y se puede repetir. Igual con `fuera_de_la_nube`,
 * de un WhatsApp que ahora mismo no está conectado con Meta: puede volver solo. Y con `sin_vincular`,
 * que no es un permiso: conectar otra vez no lo arregla. `cuenta_personal` se anota como `reconectar`,
 * sin llave: al volverla profesional hay que conectarla otra vez.
 */
export type ComoQuedo =
  | "bien" | "falta_permiso" | "mensajes_apagados" | "cuenta_personal" | "reconectar" | "fuera_de_la_nube" | "sin_vincular" | "sin_respuesta" | "fallo";

/** Son hasta tres preguntas seguidas, y la pantalla deja de esperar a los 20 segundos. */
const ESPERA_MS = 4_000;
const conPrisa = (cliente: ClienteDeTienda): ClienteDeTienda => ({ ...cliente, timeoutMs: ESPERA_MS });

type Paso = "configurar" | "llave_de_pagina" | "numero" | "prender" | "comprobar";
interface NoSePudo {
  paso: Paso;
  /** El de Meta o uno propio; null si no dio ninguno. */
  codigo: number | null | "incompletos" | "fuera_de_la_nube";
  /** No contestó, o contestó un 5xx: el número que traiga no dice nada de la cuenta. */
  caido?: boolean;
}

const fallo = (paso: Paso, { codigo, status }: FalloDeMeta): NoSePudo =>
  ({ paso, codigo, caido: status !== undefined && (status === 0 || status >= 500) });

/** Los avisos de una página o de una cuenta de WhatsApp. En las dos Meta dice si quedaron. */
interface SusAvisos {
  prender: () => ReturnType<typeof suscribirPagina>;
  estan: () => ReturnType<typeof estanSusAvisos>;
}

/** Null: Meta dice que están prendidos. */
async function estanPrendidos({ estan }: SusAvisos): Promise<NoSePudo | null> {
  const quedaron = await estan();
  if (!quedaron.ok) return fallo("comprobar", quedaron);
  return quedaron.todos ? null : { paso: "comprobar", codigo: "incompletos" };
}

async function prenderlos(suyos: SusAvisos): Promise<NoSePudo | null> {
  const prendidos = await suyos.prender();
  return prendidos.ok ? estanPrendidos(suyos) : fallo("prender", prendidos);
}

async function losDeSuPagina(cliente: ClienteDeTienda, { pagina_id: pagina }: Cuenta, app: string): Promise<SusAvisos | NoSePudo> {
  const suya = await clienteDePagina(cliente, pagina);
  if (!suya.ok) return fallo("llave_de_pagina", suya);
  return { prender: () => suscribirPagina(suya.cliente, pagina), estan: () => estanSusAvisos(suya.cliente, pagina, app) };
}

/**
 * Los de WhatsApp son de su cuenta, no del número: pueden estar prendidos y el número no estar
 * conectado con Meta. Mientras tanto ni recibe ni contesta, y prenderlos no lo arregla. Su llave
 * no se tira por eso: al cambiar de teléfono Meta lo saca y puede volver solo en unos minutos, y
 * sin ella habría que repetir toda la conexión. Si de verdad ya no vale, Meta la rechaza.
 */
async function losDeSuWhatsApp(cliente: ClienteDeTienda, { cuenta_id: numero, pagina_id: cuenta }: Cuenta, app: string): Promise<SusAvisos | NoSePudo> {
  const enLaNube = await sigueEnLaNube(cliente, numero);
  if (!enLaNube.ok) return fallo("numero", enLaNube);
  if (!enLaNube.sigue) return { paso: "numero", codigo: "fuera_de_la_nube" };
  return { prender: () => suscribirWhatsApp(cliente, cuenta), estan: () => estanSusAvisosDeWhatsApp(cliente, cuenta, app) };
}

const losSuyos = (cliente: ClienteDeTienda, cuenta: Cuenta, red: RedConectable, app: string): Promise<SusAvisos | NoSePudo> =>
  red === "whatsapp" ? losDeSuWhatsApp(cliente, cuenta, app) : losDeSuPagina(cliente, cuenta, app);

async function prenderYComprobar(cliente: ClienteDeTienda, cuenta: Cuenta, red: RedConectable, app: string): Promise<NoSePudo | null> {
  if (red === "instagram") return prenderEnInstagram(cliente, cuenta.pagina_id);
  const suyos = await losSuyos(cliente, cuenta, red, app);
  return "paso" in suyos ? suyos : prenderlos(suyos);
}

/**
 * En Instagram, sin página: con la llave de la tienda. Lo que se pregunta es si deja leer los mensajes,
 * que pueden estar apagados ahí. Qué avisos quedaron también se puede ver (GET /{cuenta}/subscribed_apps,
 * dice la guía de migración de Meta), pero falta mirar con una cuenta real qué contesta.
 */
async function prenderEnInstagram(cliente: ClienteDeTienda, cuenta: string): Promise<NoSePudo | null> {
  const prendidos = await suscribirInstagram(cliente, cuenta);
  if (!prendidos.ok) return fallo("prender", prendidos);
  const deja = await dejaLeerSusMensajes(cliente, cuenta);
  return deja.ok ? null : fallo("comprobar", deja);
}

/** Al preguntarle a un Instagram por sus mensajes, los avisos ya quedaron: que Meta no admita la pregunta, o la llave en ella, no lo cambia. */
const NO_LO_CAMBIA = new Set<MotivoDeMeta>(["llave", "dato", "sin_cuenta", "su_pais", "otro"]);

function comoQuedo({ paso, codigo, caido }: NoSePudo, red: RedConectable): Exclude<ComoQuedo, "fallo"> {
  if (caido || codigo === "incompletos" || codigo === null) return "sin_respuesta";
  if (codigo === "fuera_de_la_nube") return codigo;
  if (codigo === CODIGO_HAY_QUE_RECONECTAR) return "reconectar";
  if (codigo === CODIGO_MENSAJES_APAGADOS) return "mensajes_apagados";
  if (codigo === CODIGO_CUENTA_PERSONAL) return "cuenta_personal";
  const motivo = motivoDeMeta(codigo);
  if (motivo === "sin_vincular") return motivo;
  if (red === "instagram" && paso === "comprobar" && NO_LO_CAMBIA.has(motivo)) return "bien";
  return esDeLaLlave(codigo) ? "falta_permiso" : "sin_respuesta";
}

/** Lo arregla quien vende, y la pantalla le dice cómo: el equipo no tiene nada que hacer. */
const LO_ARREGLA_LA_TIENDA = new Set<ComoQuedo>(["mensajes_apagados", "cuenta_personal"]);

/** Van el paso y el número. El texto de Meta no: puede repetir la llave. */
function avisar({ paso, codigo }: { paso: Paso; codigo: NoSePudo["codigo"] | "sin_configurar" }, red: RedConectable, cuenta: string): void {
  Sentry.captureException(new Error("No se prendieron los avisos de una cuenta"), {
    tags: { action: "prenderAvisos", red, paso, codigo: String(codigo ?? "sin_codigo") },
    extra: { cuenta },
  });
}

/** Si Meta rechazó la llave, ya se anotó al tirarla; si la cuenta se queda como estaba, no hay qué anotar. */
async function anotado(anotar: LlaveAbierta["anotar"], quedo: Exclude<ComoQuedo, "fallo">): Promise<ComoQuedo> {
  if (quedo === "reconectar" || quedo === "sin_respuesta" || quedo === "fuera_de_la_nube" || quedo === "sin_vincular") return quedo;
  return (await anotar(quedo === "cuenta_personal" ? "reconectar" : quedo)) ? quedo : "fallo";
}

/** No quedó anotado: puede ser que su tienda la haya soltado, o se haya dado de baja, mientras se prendían. */
const SIN_ANOTAR = new Set<ComoQuedo>(["sin_respuesta", "fuera_de_la_nube", "sin_vincular", "fallo"]);

/** Solo para una cuenta que conectó su tienda: las del equipo no tienen llave propia. */
export async function prenderAvisos(cuenta: Cuenta, red: RedConectable, tienda: string): Promise<ComoQuedo> {
  const app = idDeAppMeta();
  if (!app) {
    avisar({ paso: "configurar", codigo: "sin_configurar" }, red, cuenta.id);
    return "fallo";
  }
  const llave = await llaveDeCanal({ id: cuenta.id, origen: "vendedor" }, red, tienda);
  if (!llave.ok) return llave.codigo === CODIGO_HAY_QUE_RECONECTAR ? "reconectar" : "fallo";
  if (llave.cliente === null) return "fallo";

  const cliente = conPrisa(llave.cliente);
  const noSePudo = await prenderYComprobar(cliente, cuenta, red, app);
  const quedo = noSePudo ? comoQuedo(noSePudo, red) : "bien";
  if (noSePudo && !LO_ARREGLA_LA_TIENDA.has(quedo)) avisar(noSePudo, red, cuenta.id);
  const anotada = await anotado(llave.anotar, quedo);
  if (SIN_ANOTAR.has(anotada)) await apagarSiYaNoEsDeNadie(cuenta, red, cliente);
  return anotada;
}

export interface AvisosRevisados {
  /** Cómo quedó, ya anotado. Null: no se supo o no se pudo anotar, y la cuenta se queda como estaba. */
  quedo: Revisada | null;
  /** Meta ya no los mandaba y ahora sí, aunque no se haya podido anotar. De un Instagram no se pregunta: ahí se prenden cada vez. */
  sePrendieron: boolean;
  /** Por qué no se anotó, si no es algo que se pasa solo: el número de Meta, y nunca su texto, o `fuera_de_la_nube`. */
  raro: string | null;
}

const NO_SE_SUPO: AvisosRevisados = { quedo: null, sePrendieron: false, raro: null };

/** Lo que se pasa solo: Meta no contestó o falló por dentro, vamos muy rápido, o la llave quedó en duda. */
const esTropiezo = ({ codigo, caido }: NoSePudo): boolean =>
  caido === true || codigo === CODIGO_LLAVE_EN_DUDA || (typeof codigo === "number" && sePasaSolo(codigo));

/** Donde Meta dice si están, primero se pregunta: solo se prenden si faltan. */
async function prenderSiFaltan(cliente: ClienteDeTienda, cuenta: Cuenta, red: RedConectable, app: string): Promise<{ noSePudo: NoSePudo | null; sePrendieron: boolean }> {
  if (red === "instagram") return { noSePudo: await prenderEnInstagram(cliente, cuenta.pagina_id), sePrendieron: false };
  const suyos = await losSuyos(cliente, cuenta, red, app);
  if ("paso" in suyos) return { noSePudo: suyos, sePrendieron: false };
  const faltan = await estanPrendidos(suyos);
  if (faltan?.codigo !== "incompletos") return { noSePudo: faltan, sePrendieron: false };
  const noSePudo = await prenderlos(suyos);
  return { noSePudo, sePrendieron: noSePudo === null };
}

/** Lo que solo se quita cuando Meta dice que ya se arregló. */
const ESTABA_MAL = new Set(["falta_permiso", "mensajes_apagados"]);

/** Si Meta todavía tiene ese número. Null: no es un WhatsApp, o no se supo. Lo demás se pregunta después, y solo si lo tiene. */
function sigueConMeta(noSePudo: NoSePudo | null, red: RedConectable): boolean | null {
  if (red !== "whatsapp") return null;
  if (noSePudo?.paso !== "numero") return true;
  return noSePudo.codigo === "fuera_de_la_nube" ? false : null;
}

/**
 * La revisión de cada día. `conexion` es como estaba. No avisa a Sentry cuenta por cuenta:
 * quien la llama manda un solo aviso con todas. Null: mientras tanto su tienda la soltó o se dio
 * de baja, y sus avisos se quitaron.
 */
export async function revisarAvisos(
  { cliente, anotar, anotarEnLaNube }: LlaveAbierta,
  canal: Cuenta & Pick<CanalDeMeta, "conexion" | "fuera_de_la_nube_desde">,
  red: RedConectable,
  app: string,
): Promise<AvisosRevisados | null> {
  const { noSePudo, sePrendieron } = await prenderSiFaltan(conPrisa(cliente), canal, red, app);
  const sigue = sigueConMeta(noSePudo, red);
  // De la que sigue ahí solo hay algo que quitar si estaba marcada.
  if (sigue === false || (sigue && canal.fuera_de_la_nube_desde)) await anotarEnLaNube(sigue);
  const parece = noSePudo ? comoQuedo(noSePudo, red) : "bien";
  // «Bien» sin que Meta contestara a todo: vale para la que estaba bien, y a la que no, no la arregla.
  const sinSaber = noSePudo !== null && parece === "bien" && ESTABA_MAL.has(canal.conexion);
  const quedo = await anotado(anotar, sinSaber ? "sin_respuesta" : parece);
  if (SIN_ANOTAR.has(quedo) && (await apagarSiYaNoEsDeNadie(canal, red, cliente))) return null;
  // Si falló la base, ya lo dijo quien anota; si no, su tienda la conectó otra vez mientras tanto, o
  // hay que tirar su llave y quien la revisa lo deja para el final.
  if (quedo === "fallo") return { ...NO_SE_SUPO, sePrendieron };
  if (quedo === "sin_respuesta" || quedo === "fuera_de_la_nube" || quedo === "sin_vincular") {
    return { ...NO_SE_SUPO, raro: noSePudo && !esTropiezo(noSePudo) ? String(noSePudo.codigo ?? "sin_codigo") : null };
  }
  return { quedo: quedo === "cuenta_personal" ? "reconectar" : quedo, sePrendieron, raro: null };
}
