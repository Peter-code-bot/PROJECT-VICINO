import "server-only";

/**
 * El último paso de una conexión: que Meta empiece a mandar los mensajes de esa cuenta.
 * Con la llave de la tienda se prenden sus avisos, se comprueba y se anota cómo está.
 * Corre al confirmar y cada vez que la persona toca «Reintentar» o «Comprobar de nuevo»:
 * repetirlo no cambia lo que ya estaba.
 */
import * as Sentry from "@sentry/nextjs";
import type { ClienteDeTienda } from "@/lib/whatsapp/graph";
import { CODIGO_CUENTA_PERSONAL, CODIGO_HAY_QUE_RECONECTAR, CODIGO_MENSAJES_APAGADOS } from "@/lib/whatsapp/presentacion";
import { idDeAppMeta } from "./config";
import { clienteDePagina, dejaLeerSusMensajes, estanSusAvisos, suscribirInstagram, suscribirPagina, type FalloDeMeta } from "./graph";
import { llaveDeCanal } from "./llave-de-canal";
import { motivoDeMeta, type Red } from "./presentacion";

/**
 * Cómo quedó la cuenta, ya anotado. `sin_respuesta` (de Meta) y `fallo` (nuestro) son que
 * no se supo: la cuenta se queda como estaba y se puede repetir. `cuenta_personal` se anota
 * como `reconectar`, sin llave: al volverla profesional hay que conectarla otra vez.
 */
export type ComoQuedo = "bien" | "falta_permiso" | "mensajes_apagados" | "cuenta_personal" | "reconectar" | "sin_respuesta" | "fallo";

/** Son hasta tres preguntas seguidas, y la pantalla deja de esperar a los 20 segundos. */
const ESPERA_MS = 4_000;

type Paso = "configurar" | "llave_de_pagina" | "prender" | "comprobar";
interface NoSePudo {
  paso: Paso;
  /** El de Meta o uno propio; null si no dio ninguno. */
  codigo: number | null | "incompletos";
  /** Contestó un 5xx: el número que traiga no dice nada de la cuenta. */
  caido?: boolean;
}

const fallo = (paso: Paso, { codigo, status = 0 }: FalloDeMeta): NoSePudo => ({ paso, codigo, caido: status >= 500 });

/** Null: están prendidos. */
async function prenderEnLaPagina(cliente: ClienteDeTienda, pagina: string, app: string): Promise<NoSePudo | null> {
  const suya = await clienteDePagina(cliente, pagina);
  if (!suya.ok) return fallo("llave_de_pagina", suya);
  const prendidos = await suscribirPagina(suya.cliente, pagina);
  if (!prendidos.ok) return fallo("prender", prendidos);
  const quedaron = await estanSusAvisos(suya.cliente, pagina, app);
  if (!quedaron.ok) return fallo("comprobar", quedaron);
  return quedaron.todos ? null : { paso: "comprobar", codigo: "incompletos" };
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

  const cliente = { ...llave.cliente, timeoutMs: ESPERA_MS };
  const noSePudo = red === "instagram" ? await prenderEnInstagram(cliente, cuenta.pagina) : await prenderEnLaPagina(cliente, cuenta.pagina, app);
  const quedo = noSePudo ? comoQuedo(noSePudo, red) : "bien";
  if (noSePudo && !LO_ARREGLA_LA_TIENDA.has(quedo)) avisar(noSePudo, red, cuenta.id);
  // Si Meta rechazó la llave, ya se anotó al tirarla; si no se supo, no hay qué anotar.
  if (quedo === "reconectar" || quedo === "sin_respuesta") return quedo;
  return (await llave.anotar(quedo === "cuenta_personal" ? "reconectar" : quedo)) ? quedo : "fallo";
}
