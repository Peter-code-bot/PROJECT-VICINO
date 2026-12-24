import "server-only";

/**
 * El último paso de una conexión: que Meta empiece a mandar los mensajes de esa cuenta.
 * Con la llave de la tienda se prenden sus avisos, se vuelve a preguntar si quedaron y se
 * anota cómo está. Corre al confirmar y cada vez que la persona toca «Reintentar» o
 * «Comprobar de nuevo»: repetirlo no cambia lo que ya estaba.
 */
import * as Sentry from "@sentry/nextjs";
import type { ClienteGraph } from "@/lib/whatsapp/graph";
import { CODIGO_HAY_QUE_RECONECTAR } from "@/lib/whatsapp/presentacion";
import { idDeAppMeta } from "./config";
import { clienteDePagina, estanSusAvisos, suscribirPagina } from "./graph";
import { llaveDeCanal } from "./llave-de-canal";
import { motivoDeMeta, type Red } from "./presentacion";

/**
 * Cómo quedó la cuenta, ya anotado. `sin_respuesta` (de Meta) y `fallo` (nuestro) son que
 * no se supo: la cuenta se queda como estaba y se puede repetir.
 */
export type ComoQuedo = "bien" | "falta_permiso" | "reconectar" | "sin_respuesta" | "fallo";

/** Son tres preguntas seguidas, y la pantalla deja de esperar a los 20 segundos. */
const ESPERA_MS = 4_000;

type Paso = "configurar" | "llave_de_pagina" | "prender" | "comprobar";
interface NoSePudo {
  paso: Paso;
  /** El de Meta o uno propio; null si no dio ninguno. */
  codigo: number | null | "incompletos";
}

/** Null: están prendidos. */
async function prenderEnLaPagina(cliente: ClienteGraph, pagina: string, app: string): Promise<NoSePudo | null> {
  const suya = await clienteDePagina(cliente, pagina);
  if (!suya.ok) return { paso: "llave_de_pagina", codigo: suya.codigo };
  const prendidos = await suscribirPagina(suya.cliente, pagina);
  if (!prendidos.ok) return { paso: "prender", codigo: prendidos.codigo };
  const quedaron = await estanSusAvisos(suya.cliente, pagina, app);
  if (!quedaron.ok) return { paso: "comprobar", codigo: quedaron.codigo };
  return quedaron.todos ? null : { paso: "comprobar", codigo: "incompletos" };
}

function comoQuedo({ codigo }: NoSePudo): Exclude<ComoQuedo, "bien" | "fallo"> {
  if (codigo === CODIGO_HAY_QUE_RECONECTAR) return "reconectar";
  return codigo !== "incompletos" && motivoDeMeta(codigo) === "permiso" ? "falta_permiso" : "sin_respuesta";
}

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

  const noSePudo = await prenderEnLaPagina({ ...llave.cliente, timeoutMs: ESPERA_MS }, cuenta.pagina, app);
  if (noSePudo) avisar(noSePudo, red, cuenta.id);
  const quedo = noSePudo ? comoQuedo(noSePudo) : "bien";
  // Si hay que reconectar, ya se anotó al tirar la llave; si no se supo, no hay qué anotar.
  if (quedo === "reconectar" || quedo === "sin_respuesta") return quedo;
  return (await llave.anotar(quedo)) ? quedo : "fallo";
}
