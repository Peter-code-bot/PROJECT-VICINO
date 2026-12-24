import "server-only";

/**
 * El último paso de una conexión: que Meta empiece a mandar los mensajes de esa cuenta.
 * Con la llave de la tienda se prenden sus avisos, se comprueba y se anota cómo está.
 * Corre al confirmar y cada vez que la persona toca «Reintentar» o «Comprobar de nuevo»:
 * repetirlo no cambia lo que ya estaba. Y una vez al día se revisa que sigan prendidos
 * (revisarAvisos, que llama lib/redes/revisar-cuentas.ts).
 */
import * as Sentry from "@sentry/nextjs";
import type { ClienteDeTienda, ClienteGraph } from "@/lib/whatsapp/graph";
import { CODIGO_CUENTA_PERSONAL, CODIGO_HAY_QUE_RECONECTAR, CODIGO_LLAVE_EN_DUDA, CODIGO_MENSAJES_APAGADOS } from "@/lib/whatsapp/presentacion";
import { apagarSiYaNoEsDeNadie } from "./apagar-avisos";
import type { CanalDeMeta } from "./conexiones";
import { idDeAppMeta } from "./config";
import { clienteDePagina, dejaLeerSusMensajes, estanSusAvisos, suscribirInstagram, suscribirPagina, type FalloDeMeta } from "./graph";
import { llaveDeCanal, type LlaveAbierta, type Revisada } from "./llave-de-canal";
import { motivoDeMeta, type Red } from "./presentacion";

/**
 * Cómo quedó la cuenta, ya anotado. `sin_respuesta` (de Meta) y `fallo` (nuestro) son que
 * no se supo: la cuenta se queda como estaba y se puede repetir. `cuenta_personal` se anota
 * como `reconectar`, sin llave: al volverla profesional hay que conectarla otra vez.
 */
export type ComoQuedo = "bien" | "falta_permiso" | "mensajes_apagados" | "cuenta_personal" | "reconectar" | "sin_respuesta" | "fallo";

/** Son hasta tres preguntas seguidas, y la pantalla deja de esperar a los 20 segundos. */
const ESPERA_MS = 4_000;
const conPrisa = (cliente: ClienteDeTienda): ClienteDeTienda => ({ ...cliente, timeoutMs: ESPERA_MS });

type Paso = "configurar" | "llave_de_pagina" | "prender" | "comprobar";
interface NoSePudo {
  paso: Paso;
  /** El de Meta o uno propio; null si no dio ninguno. */
  codigo: number | null | "incompletos";
  /** No contestó, o contestó un 5xx: el número que traiga no dice nada de la cuenta. */
  caido?: boolean;
}

const fallo = (paso: Paso, { codigo, status }: FalloDeMeta): NoSePudo =>
  ({ paso, codigo, caido: status !== undefined && (status === 0 || status >= 500) });

/** Null: Meta dice que están prendidos. */
async function estanPrendidos(suya: ClienteGraph, pagina: string, app: string): Promise<NoSePudo | null> {
  const quedaron = await estanSusAvisos(suya, pagina, app);
  if (!quedaron.ok) return fallo("comprobar", quedaron);
  return quedaron.todos ? null : { paso: "comprobar", codigo: "incompletos" };
}

async function prenderlos(suya: ClienteGraph, pagina: string, app: string): Promise<NoSePudo | null> {
  const prendidos = await suscribirPagina(suya, pagina);
  return prendidos.ok ? estanPrendidos(suya, pagina, app) : fallo("prender", prendidos);
}

async function prenderEnLaPagina(cliente: ClienteDeTienda, pagina: string, app: string): Promise<NoSePudo | null> {
  const suya = await clienteDePagina(cliente, pagina);
  return suya.ok ? prenderlos(suya.cliente, pagina, app) : fallo("llave_de_pagina", suya);
}

/**
 * En Instagram, sin página: con la llave de la tienda. Meta no dice cómo ver qué avisos
 * quedaron; lo que se pregunta es si deja leer los mensajes, que pueden estar apagados ahí.
 */
async function prenderEnInstagram(cliente: ClienteDeTienda, cuenta: string): Promise<NoSePudo | null> {
  const prendidos = await suscribirInstagram(cliente, cuenta);
  if (!prendidos.ok) return fallo("prender", prendidos);
  const deja = await dejaLeerSusMensajes(cliente, cuenta);
  return deja.ok ? null : fallo("comprobar", deja);
}

function comoQuedo({ paso, codigo, caido }: NoSePudo, red: Red): Exclude<ComoQuedo, "fallo"> {
  if (caido || codigo === "incompletos" || codigo === null) return "sin_respuesta";
  if (codigo === CODIGO_HAY_QUE_RECONECTAR) return "reconectar";
  if (codigo === CODIGO_MENSAJES_APAGADOS) return "mensajes_apagados";
  if (codigo === CODIGO_CUENTA_PERSONAL) return "cuenta_personal";
  const motivo = motivoDeMeta(codigo);
  if (motivo === "permiso") return "falta_permiso";
  // Los avisos ya quedaron: que Meta no admita la pregunta por los mensajes, o la llave en ella, no lo cambia.
  return red === "instagram" && paso === "comprobar" && motivo === "otro" ? "bien" : "sin_respuesta";
}

/** Lo arregla quien vende, y la pantalla le dice cómo: el equipo no tiene nada que hacer. */
const LO_ARREGLA_LA_TIENDA = new Set<ComoQuedo>(["mensajes_apagados", "cuenta_personal"]);

/** Van el paso y el número. El texto de Meta no: puede repetir la llave. */
function avisar({ paso, codigo }: { paso: Paso; codigo: NoSePudo["codigo"] | "sin_configurar" }, red: Red, cuenta: string): void {
  Sentry.captureException(new Error("No se prendieron los avisos de una cuenta"), {
    tags: { action: "prenderAvisos", red, paso, codigo: String(codigo ?? "sin_codigo") },
    extra: { cuenta },
  });
}

/** Si Meta rechazó la llave, ya se anotó al tirarla; si no se supo, no hay qué anotar. */
async function anotado(anotar: LlaveAbierta["anotar"], quedo: Exclude<ComoQuedo, "fallo">): Promise<ComoQuedo> {
  if (quedo === "reconectar" || quedo === "sin_respuesta") return quedo;
  return (await anotar(quedo === "cuenta_personal" ? "reconectar" : quedo)) ? quedo : "fallo";
}

/** No quedó anotado: puede ser que su tienda la haya soltado, o se haya dado de baja, mientras se prendían. */
const SIN_ANOTAR = new Set<ComoQuedo>(["sin_respuesta", "fallo"]);

/** Solo para una cuenta que conectó su tienda: las del equipo no tienen llave propia. */
export async function prenderAvisos(cuenta: { id: string; pagina: string }, red: Red, tienda: string): Promise<ComoQuedo> {
  const app = idDeAppMeta();
  if (!app) {
    avisar({ paso: "configurar", codigo: "sin_configurar" }, red, cuenta.id);
    return "fallo";
  }
  const llave = await llaveDeCanal({ id: cuenta.id, origen: "vendedor" }, red, tienda);
  if (!llave.ok) return llave.codigo === CODIGO_HAY_QUE_RECONECTAR ? "reconectar" : "fallo";
  if (llave.cliente === null) return "fallo";

  const cliente = conPrisa(llave.cliente);
  const noSePudo = red === "instagram" ? await prenderEnInstagram(cliente, cuenta.pagina) : await prenderEnLaPagina(cliente, cuenta.pagina, app);
  const quedo = noSePudo ? comoQuedo(noSePudo, red) : "bien";
  if (noSePudo && !LO_ARREGLA_LA_TIENDA.has(quedo)) avisar(noSePudo, red, cuenta.id);
  const anotada = await anotado(llave.anotar, quedo);
  // Lo que conecta una tienda recibe en la misma cuenta: su página, o su Instagram.
  if (SIN_ANOTAR.has(anotada)) await apagarSiYaNoEsDeNadie({ id: cuenta.id, cuenta_id: cuenta.pagina, pagina_id: cuenta.pagina }, red, cliente);
  return anotada;
}

export interface AvisosRevisados {
  /** Cómo quedó, ya anotado. Null: no se supo o no se pudo anotar, y la cuenta se queda como estaba. */
  quedo: Revisada | null;
  /** Meta ya no los mandaba y ahora sí, aunque no se haya podido anotar. De un Instagram no se sabe: ahí se prenden cada vez. */
  sePrendieron: boolean;
  /** Por qué no se supo, si no es algo que se pasa solo: el número de Meta, y nunca su texto. */
  raro: string | null;
}

const NO_SE_SUPO: AvisosRevisados = { quedo: null, sePrendieron: false, raro: null };

/** Lo que se pasa solo: Meta no contestó o falló por dentro, vamos muy rápido, o la llave quedó en duda. */
const esTropiezo = ({ codigo, caido }: NoSePudo): boolean =>
  caido === true || codigo === CODIGO_LLAVE_EN_DUDA
  || (typeof codigo === "number" && ["ritmo", "temporal"].includes(motivoDeMeta(codigo)));

/** En una página, primero se pregunta: solo se prenden si faltan. */
async function revisarLaPagina(cliente: ClienteDeTienda, pagina: string, app: string): Promise<{ noSePudo: NoSePudo | null; sePrendieron: boolean }> {
  const suya = await clienteDePagina(cliente, pagina);
  if (!suya.ok) return { noSePudo: fallo("llave_de_pagina", suya), sePrendieron: false };
  const faltan = await estanPrendidos(suya.cliente, pagina, app);
  if (faltan?.codigo !== "incompletos") return { noSePudo: faltan, sePrendieron: false };
  const noSePudo = await prenderlos(suya.cliente, pagina, app);
  return { noSePudo, sePrendieron: noSePudo === null };
}

/** Lo que solo se quita cuando Meta dice que ya se arregló. */
const ESTABA_MAL = new Set(["falta_permiso", "mensajes_apagados"]);

/**
 * La revisión de cada día. `conexion` es como estaba. No avisa a Sentry cuenta por cuenta:
 * quien la llama manda un solo aviso con todas. Null: mientras tanto su tienda la soltó o se dio
 * de baja, y sus avisos se quitaron.
 */
export async function revisarAvisos(
  { cliente, anotar }: LlaveAbierta,
  canal: Pick<CanalDeMeta, "id" | "cuenta_id" | "pagina_id" | "conexion">,
  red: Red,
  app: string,
): Promise<AvisosRevisados | null> {
  const { pagina_id: pagina, conexion } = canal;
  const { noSePudo, sePrendieron } = red === "instagram"
    ? { noSePudo: await prenderEnInstagram(conPrisa(cliente), pagina), sePrendieron: false }
    : await revisarLaPagina(conPrisa(cliente), pagina, app);
  const parece = noSePudo ? comoQuedo(noSePudo, red) : "bien";
  // «Bien» sin que Meta contestara a todo: vale para la que estaba bien, y a la que no, no la arregla.
  const sinSaber = noSePudo !== null && parece === "bien" && ESTABA_MAL.has(conexion);
  const quedo = await anotado(anotar, sinSaber ? "sin_respuesta" : parece);
  if (SIN_ANOTAR.has(quedo) && (await apagarSiYaNoEsDeNadie(canal, red, cliente))) return null;
  // Si falló la base, ya lo dijo quien anota; si no, su tienda la conectó otra vez mientras tanto.
  if (quedo === "fallo") return { ...NO_SE_SUPO, sePrendieron };
  if (quedo === "sin_respuesta") return { ...NO_SE_SUPO, raro: noSePudo && !esTropiezo(noSePudo) ? String(noSePudo.codigo ?? "sin_codigo") : null };
  return { quedo: quedo === "cuenta_personal" ? "reconectar" : quedo, sePrendieron, raro: null };
}
